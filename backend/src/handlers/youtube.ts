/**
 * YouTube publishing API.
 *
 *   GET  /youtube/connection                 → { configured, channels }
 *   POST /youtube/connect     { returnTo }   → { authUrl }  (Google consent screen)
 *   GET  /youtube/oauth/callback             ← Google; stores the channel, redirects back (no password: Google calls it)
 *   POST /youtube/disconnect  { channelId }  → revokes and forgets the channel
 *   GET  /projects/{id}/youtube              → readiness of each scene + the current job
 *   POST /projects/{id}/youtube/publish      { channelId, segmentIds?, options } → starts a job
 *   POST /projects/{id}/youtube/resume       → retries what didn't upload (after a quota pause, a failure or a stall)
 *   POST /projects/{id}/youtube/cancel       → stops before the next scene; uploaded scenes stay up
 *
 * Publishing uploads the scenes as last rendered for export; it never renders.
 * No caption tracks: captions appear only if burned in at render time.
 */
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { randomUUID } from "crypto";
import { checkAuth } from "../utils/auth";
import { consumeState, exchangeCode, revoke, safeReturnTo, startConnect, YOUTUBE_SCOPES, accessToken } from "../services/youtube/oauth";
import { getMyChannel } from "../services/youtube/api";
import { isConfigured, loadChannels, publicChannel, saveChannels, YouTubeNotConfigured } from "../services/youtube/secrets";
import { detailKey, readDetail, STALE_MS, tally, updateSummary, writeDetail, type PublishJobDetail, type PublishJobSummary, type PublishScene } from "../services/youtube/job";
import { parseOptions, SHORTS_MAX_SECONDS, YOUTUBE_CATEGORIES } from "../services/youtube/metadata";
import { readSegmentMetadata } from "../services/segmentMetadataStore";
import { computeSegmentRenderFingerprint } from "../utils/segmentRenderFingerprint";
import { DEFAULT_CAPTION_SETTINGS, mergeCaptionSettings } from "../utils/caption-settings";

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const lambda = new LambdaClient({});
const PROJECTS_TABLE = process.env.PROJECTS_TABLE!;
const ASSETS_TABLE = process.env.ASSETS_TABLE!;
const BUCKET_NAME = process.env.BUCKET_NAME!;
const WORKER = process.env.YOUTUBE_WORKER_FUNCTION_NAME!;

const json = (statusCode: number, body: unknown): APIGatewayProxyResult => ({
  statusCode,
  headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  body: JSON.stringify(body),
});

const redirect = (to: string): APIGatewayProxyResult => ({ statusCode: 302, headers: { Location: to }, body: "" });

function withParam(url: string, key: string, value: string): string {
  const u = new URL(url);
  u.searchParams.set(key, value);
  return u.toString();
}

export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const v2 = event as unknown as { rawPath?: string; requestContext?: { http?: { method?: string } } };
  const path = v2.rawPath ?? event.path ?? "";
  const method = v2.requestContext?.http?.method ?? event.httpMethod ?? "GET";

  // Google redirects here after consent: no password header, the one-time state is the check
  if (method === "GET" && path.endsWith("/youtube/oauth/callback")) return oauthCallback(event);

  const denied = await checkAuth(event);
  if (denied) return denied;

  try {
    const body = (() => {
      try {
        return JSON.parse(event.body || "{}") as Record<string, unknown>;
      } catch {
        return {};
      }
    })();
    if (path.endsWith("/youtube/connection") && method === "GET") {
      const channels = await loadChannels();
      return json(200, { configured: await isConfigured(), channels: Object.values(channels).map(publicChannel) });
    }
    if (path.endsWith("/youtube/connect") && method === "POST") {
      const returnTo = safeReturnTo(body.returnTo);
      if (!returnTo) return json(400, { error: "returnTo must be a page of this app" });
      return json(200, { authUrl: await startConnect(BUCKET_NAME, returnTo) });
    }
    if (path.endsWith("/youtube/disconnect") && method === "POST") {
      const channels = await loadChannels();
      const id = String(body.channelId ?? "");
      const ch = channels[id];
      if (!ch) return json(404, { error: "That channel isn't connected" });
      await revoke(ch.refreshToken);
      delete channels[id];
      await saveChannels(channels);
      return json(200, { channels: Object.values(channels).map(publicChannel) });
    }

    const projectId = event.pathParameters?.projectId;
    if (!projectId) return json(404, { error: "Not found" });
    if (path.endsWith("/youtube") && method === "GET") return projectStatus(projectId);
    if (path.endsWith("/youtube/publish") && method === "POST") return publish(projectId, body);
    if (path.endsWith("/youtube/resume") && method === "POST") return resume(projectId);
    if (path.endsWith("/youtube/cancel") && method === "POST") return cancel(projectId);
    return json(404, { error: "Not found" });
  } catch (err) {
    if (err instanceof YouTubeNotConfigured) return json(503, { error: err.message, code: "not_configured" });
    console.error("[youtube] request failed:", err);
    return json(500, { error: (err as Error).message });
  }
};

async function oauthCallback(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  const q = event.queryStringParameters ?? {};
  const state = q.state ? await consumeState(BUCKET_NAME, q.state) : null;
  if (!state) return json(400, { error: "This sign-in link expired or was already used. Start again from Qlio." });
  const back = (result: string, detail?: string) => {
    let to = withParam(state.returnTo, "youtube", result);
    if (detail) to = withParam(to, "youtubeError", detail.slice(0, 160));
    return redirect(to);
  };
  if (q.error) return back("error", q.error === "access_denied" ? "You didn't allow access." : q.error);
  if (!q.code) return back("error", "Google didn't send a sign-in code.");
  try {
    const tokens = await exchangeCode(q.code);
    if (!tokens.refresh_token) return back("error", "Google didn't grant offline access. Try connecting again.");
    const granted = (tokens.scope ?? "").split(" ");
    if (!YOUTUBE_SCOPES.every((s) => granted.includes(s))) return back("error", "Uploading needs every permission on the Google screen.");
    const channel = await getMyChannel(tokens.access_token);
    const channels = await loadChannels();
    channels[channel.channelId] = {
      ...channel,
      refreshToken: tokens.refresh_token,
      scopes: granted,
      connectedAt: new Date().toISOString(),
    };
    await saveChannels(channels);
    return back("connected");
  } catch (err) {
    console.error("[youtube] connecting failed:", err);
    return back("error", (err as Error).message);
  }
}

interface ProjectRow {
  projectId: string;
  assetId: string;
  title?: string;
  segments?: Array<{ id: string; startTime: number; endTime: number; title?: string; framing?: never }>;
  segmentRenders?: Array<{ segmentId: string; bucket: string; key: string; contentHash?: string }>;
  captionSettings?: Record<string, unknown>;
  globalFraming?: { aspectRatio: string; enabled?: boolean; squareTop?: boolean };
  youtubePublishJob?: PublishJobSummary;
  [k: string]: unknown;
}

async function loadProject(projectId: string): Promise<ProjectRow | null> {
  const res = await doc.send(new GetCommand({ TableName: PROJECTS_TABLE, Key: { projectId }, ConsistentRead: true }));
  return (res.Item as ProjectRow | undefined) ?? null;
}

/** Each scene in story order with whether it can go to YouTube as is. */
async function readiness(project: ProjectRow) {
  const asset = (await doc.send(new GetCommand({ TableName: ASSETS_TABLE, Key: { assetId: project.assetId }, ProjectionExpression: "transcriptionVersion, title, showInfo" }))).Item ?? {};
  const captionSettings = mergeCaptionSettings(DEFAULT_CAPTION_SETTINGS, project.captionSettings as never);
  const globalFraming = project.globalFraming ?? { aspectRatio: "9:16", enabled: true };
  const vertical = globalFraming.enabled !== false && (globalFraming.aspectRatio === "9:16" || globalFraming.aspectRatio === "1:1" || Boolean(globalFraming.squareTop));
  const metadata = await readSegmentMetadata(project);
  const renders = new Map((project.segmentRenders ?? []).map((r) => [r.segmentId, r]));
  const segments = [...(project.segments ?? [])].sort((a, b) => a.startTime - b.startTime);
  const scenes = segments.map((s, i) => {
    const render = renders.get(s.id);
    const fingerprint = computeSegmentRenderFingerprint(
      s as never,
      captionSettings as never,
      globalFraming as never,
      typeof asset.transcriptionVersion === "string" ? asset.transcriptionVersion : undefined,
    );
    const meta = metadata.find((m) => m.segmentId === s.id);
    const duration = Math.max(0, s.endTime - s.startTime);
    return {
      segmentId: s.id,
      part: i + 1,
      title: s.title || `Part ${i + 1}`,
      duration,
      isShort: vertical && duration <= SHORTS_MAX_SECONDS,
      rendered: Boolean(render?.key),
      current: Boolean(render?.key && render.contentHash === fingerprint),
      render: render?.key ? { bucket: render.bucket, key: render.key } : null,
      thumbnailKey: meta?.thumbnailKey ?? null,
      hasMetadata: Boolean(meta?.descriptions || meta?.aeo),
    };
  });
  const showInfo = (asset.showInfo ?? {}) as { series?: string };
  const series = (typeof showInfo.series === "string" && showInfo.series.trim()) || (typeof asset.title === "string" ? asset.title : "") || project.title || "";
  return { scenes, vertical, captionsBurnedIn: captionSettings.enabled === true, series };
}

async function projectStatus(projectId: string) {
  const project = await loadProject(projectId);
  if (!project) return json(404, { error: "Project not found" });
  const [ready, channels, configured] = await Promise.all([readiness(project), loadChannels(), isConfigured()]);
  const summary = project.youtubePublishJob ?? null;
  const detail = summary ? await readDetail(BUCKET_NAME, summary.detailKey) : null;
  const stalled = summary?.status === "uploading" && Date.now() - Date.parse(summary.heartbeatAt) > STALE_MS;
  return json(200, {
    configured,
    channels: Object.values(channels).map(publicChannel),
    categories: Object.entries(YOUTUBE_CATEGORIES).map(([id, label]) => ({ id, label })),
    scenes: ready.scenes.map(({ render: _r, ...s }) => s),
    vertical: ready.vertical,
    captionsBurnedIn: ready.captionsBurnedIn,
    series: ready.series,
    job: summary
      ? {
          ...summary,
          stalled,
          scenes: (detail?.scenes ?? []).map((s) => ({
            segmentId: s.segmentId,
            part: s.part,
            title: s.title,
            status: s.status,
            url: s.url ?? null,
            publishAt: s.publishAt ?? null,
            isShort: s.isShort,
            thumbnail: s.thumbnail ?? null,
            thumbnailNote: s.thumbnailNote ?? null,
            playlist: s.playlist ?? null,
            error: s.error ?? null,
          })),
        }
      : null,
  });
}

const ACTIVE = new Set(["queued", "uploading"]);

async function startWorker(projectId: string, jobId: string) {
  await lambda.send(new InvokeCommand({ FunctionName: WORKER, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ projectId, jobId })) }));
}

async function publish(projectId: string, body: Record<string, unknown>) {
  const project = await loadProject(projectId);
  if (!project) return json(404, { error: "Project not found" });
  const existing = project.youtubePublishJob;
  if (existing && ACTIVE.has(existing.status) && Date.now() - Date.parse(existing.heartbeatAt) < STALE_MS) {
    return json(409, { error: "This project is already publishing. Wait for it to finish or cancel it." });
  }
  const parsed = parseOptions(body.options);
  if (!parsed.ok) return json(400, { error: parsed.error });
  const channels = await loadChannels();
  const channelId = String(body.channelId ?? "");
  const channel = channels[channelId];
  if (!channel) return json(400, { error: "Connect a YouTube channel first" });
  // The channel's sign-in still works before we commit to a job
  await accessToken(channel.refreshToken);

  const ready = await readiness(project);
  const wanted = Array.isArray(body.segmentIds) && body.segmentIds.length ? new Set(body.segmentIds.map(String)) : null;
  const chosen = ready.scenes.filter((s) => !wanted || wanted.has(s.segmentId));
  if (!chosen.length) return json(400, { error: "No scenes to publish" });
  const notReady = chosen.filter((s) => !s.current);
  if (notReady.length) {
    return json(409, {
      error: `${notReady.length} scene${notReady.length === 1 ? " hasn't" : "s haven't"} been rendered since the last change. Export first, then publish.`,
      code: "needs_render",
      segmentIds: notReady.map((s) => s.segmentId),
    });
  }

  const jobId = randomUUID();
  const now = new Date().toISOString();
  const key = detailKey(projectId, jobId);
  const scenes: PublishScene[] = chosen.map((s, i) => ({
    segmentId: s.segmentId,
    part: i + 1,
    title: s.title,
    duration: s.duration,
    isShort: s.isShort,
    render: s.render!,
    thumbnailKey: s.thumbnailKey,
    status: "pending",
  }));
  const detail: PublishJobDetail = { jobId, projectId, channelId, options: parsed.value, series: ready.series, playlistId: null, scenes };
  await writeDetail(BUCKET_NAME, key, detail);
  const summary: PublishJobSummary = {
    jobId,
    status: "queued",
    channelId,
    channelTitle: channel.title,
    ...tally(detail),
    createdAt: now,
    updatedAt: now,
    heartbeatAt: now,
    playlistUrl: null,
    message: null,
    detailKey: key,
  };
  await doc.send(
    new UpdateCommand({
      TableName: PROJECTS_TABLE,
      Key: { projectId },
      UpdateExpression: "SET youtubePublishJob = :j",
      ExpressionAttributeValues: { ":j": summary },
    }),
  );
  await startWorker(projectId, jobId);
  return json(202, { job: summary });
}

async function resume(projectId: string) {
  const project = await loadProject(projectId);
  const summary = project?.youtubePublishJob;
  if (!project || !summary) return json(404, { error: "Nothing to resume" });
  const stalled = ACTIVE.has(summary.status) && Date.now() - Date.parse(summary.heartbeatAt) > STALE_MS;
  if (ACTIVE.has(summary.status) && !stalled) return json(409, { error: "It's still publishing" });
  if (summary.status === "completed") return json(409, { error: "Everything is already up" });
  const detail = await readDetail(BUCKET_NAME, summary.detailKey);
  if (!detail) return json(410, { error: "The job's details are gone; start a new publish" });
  for (const s of detail.scenes) if (s.status !== "uploaded") s.status = "pending";
  await writeDetail(BUCKET_NAME, summary.detailKey, detail);
  await updateSummary(doc, PROJECTS_TABLE, projectId, summary.jobId, { status: "queued", message: null, heartbeatAt: new Date().toISOString(), ...tally(detail) });
  await startWorker(projectId, summary.jobId);
  return json(202, { ok: true });
}

async function cancel(projectId: string) {
  const project = await loadProject(projectId);
  const summary = project?.youtubePublishJob;
  if (!summary || !ACTIVE.has(summary.status)) return json(409, { error: "Nothing is publishing" });
  await updateSummary(doc, PROJECTS_TABLE, projectId, summary.jobId, { status: "cancelled", message: "Cancelled. Scenes already uploaded stay on YouTube." });
  return json(200, { ok: true });
}
