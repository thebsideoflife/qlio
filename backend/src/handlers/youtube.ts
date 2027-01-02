/**
 * Publish to YouTube. Every publish asks the person to sign in with Google;
 * Qlio keeps no YouTube access afterwards.
 *
 *   GET  /projects/{id}/youtube           → whether it's set up, each part's readiness, the current upload
 *   POST /projects/{id}/youtube/publish   { segmentIds?, returnTo } → { authUrl }: sign in, then the upload starts
 *   POST /projects/{id}/youtube/resume    { returnTo } → { authUrl }: sign in again to finish what didn't upload
 *   POST /projects/{id}/youtube/cancel    → stops before the next part; uploaded parts stay up
 *   GET  /youtube/oauth/callback          ← Google; starts the upload, sends the person back (no password: Google calls it)
 *
 * It uploads the parts as last exported (captions only if burned in; no caption
 * tracks), private, titled "Scene | Series, Part N". Everything else is changed
 * in YouTube Studio.
 */
import { burnedCaptionSettings, captionSettingsForTarget } from "../utils/caption-placement";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { randomUUID } from "crypto";
import { checkAuth } from "../utils/auth";
import { consumeState, exchangeCode, revoke, safeReturnTo, startSignIn, YOUTUBE_SCOPES } from "../services/youtube/oauth";
import { getMyChannel } from "../services/youtube/api";
import { isConfigured, YouTubeNotConfigured } from "../services/youtube/secrets";
import { detailKey, readDetail, STALE_MS, tally, updateSummary, writeDetail, type PublishJobDetail, type PublishJobSummary, type PublishScene } from "../services/youtube/job";
import { youtubeLanguage } from "../services/youtube/metadata";
import { seriesMetadataForCut } from "../services/youtube/forProject";
import { DEFAULT_PUBLISH_OPTIONS, SHORTS_MAX_SECONDS } from "../services/youtube/metadata";
import { readSegmentMetadata } from "../services/segmentMetadataStore";
import { computeSegmentRenderFingerprint, RENDER_PIPELINE_VERSION } from "../utils/segmentRenderFingerprint";
import { DEFAULT_CAPTION_SETTINGS, mergeCaptionSettings } from "../utils/caption-settings";
import { firstSegmentIdOf, introForSegment, parseIntroClip } from "../utils/introClip";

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

function withParams(url: string, params: Record<string, string>): string {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const v2 = event as unknown as { rawPath?: string; requestContext?: { http?: { method?: string } } };
  const path = v2.rawPath ?? event.path ?? "";
  const method = v2.requestContext?.http?.method ?? event.httpMethod ?? "GET";

  // Google sends the person here after sign-in: no password header, the one-time state is the check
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
    const projectId = event.pathParameters?.projectId;
    if (!projectId) return json(404, { error: "Not found" });
    if (path.endsWith("/youtube") && method === "GET") return projectStatus(projectId);
    if (path.endsWith("/youtube/publish") && method === "POST") return startPublish(projectId, body);
    if (path.endsWith("/youtube/resume") && method === "POST") return startResume(projectId, body);
    if (path.endsWith("/youtube/cancel") && method === "POST") return cancel(projectId);
    return json(404, { error: "Not found" });
  } catch (err) {
    if (err instanceof YouTubeNotConfigured) return json(503, { error: err.message, code: "not_configured" });
    console.error("[youtube] request failed:", err);
    return json(500, { error: (err as Error).message });
  }
};

interface ProjectRow {
  projectId: string;
  assetId: string;
  title?: string;
  segments?: Array<{ id: string; startTime: number; endTime: number; title?: string; framing?: never }>;
  segmentRenders?: Array<{ segmentId: string; bucket: string; key: string; contentHash?: string }>;
  /** YouTube Shorts' own renders, apart from the Export page's. */
  shortsRenders?: Array<{ segmentId: string; bucket: string; key: string; contentHash?: string }>;
  captionSettings?: Record<string, unknown>;
  globalFraming?: { aspectRatio: string; enabled?: boolean; squareTop?: boolean };
  introClip?: unknown;
  youtubePublishJob?: PublishJobSummary;
  [k: string]: unknown;
}

async function loadProject(projectId: string): Promise<ProjectRow | null> {
  const res = await doc.send(new GetCommand({ TableName: PROJECTS_TABLE, Key: { projectId }, ConsistentRead: true }));
  return (res.Item as ProjectRow | undefined) ?? null;
}

/** Each part in story order with whether its exported file is current (same fingerprint as the Export page). */
async function readiness(project: ProjectRow) {
  const asset = (await doc.send(new GetCommand({ TableName: ASSETS_TABLE, Key: { assetId: project.assetId }, ProjectionExpression: "assetId, transcriptionVersion, title, showInfo, originalName, titleFacts, nameFixes, #category", ExpressionAttributeNames: { "#category": "category" } }))).Item ?? {};
  // YouTube Shorts is its own export: its own files, its own caption rules
  const captionSettings = captionSettingsForTarget(mergeCaptionSettings(DEFAULT_CAPTION_SETTINGS, project.captionSettings as never), "youtube_shorts");
  const globalFraming = project.globalFraming ?? { aspectRatio: "9:16", enabled: true };
  const vertical = globalFraming.enabled !== false && (globalFraming.aspectRatio === "9:16" || globalFraming.aspectRatio === "1:1" || Boolean(globalFraming.squareTop));
  const metadata = await readSegmentMetadata(project);
  const renders = new Map((project.shortsRenders ?? []).map((r) => [r.segmentId, r]));
  const segments = [...(project.segments ?? [])].sort((a, b) => a.startTime - b.startTime);
  const intro = parseIntroClip(project.introClip, project.projectId);
  const firstId = firstSegmentIdOf(segments);
  const scenes = segments.map((s, i) => {
    const render = renders.get(s.id);
    const fingerprint = computeSegmentRenderFingerprint(
      s as never,
      captionSettings as never,
      globalFraming as never,
      typeof asset.transcriptionVersion === "string" ? asset.transcriptionVersion : undefined,
      RENDER_PIPELINE_VERSION,
      introForSegment(intro, s.id, firstId),
    );
    const meta = metadata.find((m) => m.segmentId === s.id);
    const duration = Math.max(0, s.endTime - s.startTime) + (introForSegment(intro, s.id, firstId)?.durationSec ?? 0);
    return {
      segmentId: s.id,
      part: i + 1,
      title: s.title || `Part ${i + 1}`,
      startTime: s.startTime,
      endTime: s.endTime,
      duration,
      isShort: vertical && duration <= SHORTS_MAX_SECONDS,
      rendered: Boolean(render?.key),
      current: Boolean(render?.key && render.contentHash === fingerprint),
      render: render?.key ? { bucket: render.bucket, key: render.key } : null,
      thumbnailKey: meta?.thumbnailKey ?? null,
    };
  });
  const showInfo = (asset.showInfo ?? {}) as { series?: string };
  const series = (typeof showInfo.series === "string" && showInfo.series.trim()) || (typeof asset.title === "string" ? asset.title : "") || project.title || "";
  const language = youtubeLanguage((captionSettings as { activeLanguage?: unknown }).activeLanguage, null);
  const burned = burnedCaptionSettings(captionSettings);
  return {
    scenes,
    vertical,
    captionsBurnedIn: burned.enabled === true,
    // Burned-in captions placed clear of the Shorts buttons and title
    captionsShortsSafe: burned.enabled === true && (captionSettings as { placement?: unknown }).placement === "shorts",
    series,
    language,
    asset,
    metadata,
  };
}

const ACTIVE = new Set(["queued", "uploading"]);
const isLive = (s?: PublishJobSummary) => Boolean(s && ACTIVE.has(s.status) && Date.now() - Date.parse(s.heartbeatAt) < STALE_MS);

async function projectStatus(projectId: string) {
  const project = await loadProject(projectId);
  if (!project) return json(404, { error: "Project not found" });
  const [ready, configured] = await Promise.all([readiness(project), isConfigured()]);
  const preview = new Map<string, string>();
  try {
    const built = await seriesMetadataForCut({
      bucket: BUCKET_NAME,
      asset: ready.asset,
      titleName: ready.series,
      vertical: ready.vertical,
      parts: ready.scenes.map((s) => ({ segmentId: s.segmentId, part: s.part, title: s.title, startTime: s.startTime, endTime: s.endTime, durationSec: s.duration })),
      metadata: ready.metadata,
    });
    for (const s of ready.scenes) {
      const b = built.parts.find((x) => x.part === s.part);
      if (b) preview.set(s.segmentId, b.title);
    }
  } catch {
    /* titles are a preview only */
  }
  const summary = project.youtubePublishJob ?? null;
  const detail = summary ? await readDetail(BUCKET_NAME, summary.detailKey) : null;
  return json(200, {
    configured,
    scenes: ready.scenes.map(({ render: _r, thumbnailKey: _t, ...s }) => ({ ...s, youtubeTitle: preview.get(s.segmentId) ?? null })),
    vertical: ready.vertical,
    captionsBurnedIn: ready.captionsBurnedIn,
    captionsShortsSafe: ready.captionsShortsSafe,
    series: ready.series,
    job: summary
      ? {
          ...summary,
          stalled: ACTIVE.has(summary.status) && !isLive(summary),
          scenes: (detail?.scenes ?? []).map((s) => ({
            segmentId: s.segmentId,
            part: s.part,
            title: s.title,
            status: s.status,
            url: s.url ?? null,
            isShort: s.isShort,
            thumbnail: s.thumbnail ?? null,
            thumbnailNote: s.thumbnailNote ?? null,
            error: s.error ?? null,
          })),
        }
      : null,
  });
}

/** Checks the parts are exported, then sends the person to Google to sign in; the upload starts on their return. */
async function startPublish(projectId: string, body: Record<string, unknown>) {
  const returnTo = safeReturnTo(body.returnTo);
  if (!returnTo) return json(400, { error: "returnTo must be a page of this app" });
  const project = await loadProject(projectId);
  if (!project) return json(404, { error: "Project not found" });
  if (isLive(project.youtubePublishJob)) return json(409, { error: "This cut is already uploading. Wait for it to finish or cancel it." });
  const ready = await readiness(project);
  const wanted = Array.isArray(body.segmentIds) && body.segmentIds.length ? new Set(body.segmentIds.map(String)) : null;
  const chosen = ready.scenes.filter((s) => !wanted || wanted.has(s.segmentId));
  if (!chosen.length) return json(400, { error: "No parts to publish" });
  // A vertical cut goes up as Shorts, which YouTube caps at 3:00
  const tooLong = ready.vertical ? chosen.filter((s) => s.duration > SHORTS_MAX_SECONDS + 0.05) : [];
  if (tooLong.length) {
    return json(409, {
      error: `${tooLong.map((s) => `Part ${s.part}`).join(", ")} ${tooLong.length === 1 ? "runs" : "run"} past 3:00, the YouTube Shorts limit. Trim ${tooLong.length === 1 ? "it" : "them"}, or publish the other parts.`,
      code: "too_long",
    });
  }
  const notReady = chosen.filter((s) => !s.current);
  if (notReady.length) {
    return json(409, {
      error: `${notReady.length} part${notReady.length === 1 ? " has" : "s have"} changed since the last export. Export again, then publish.`,
      code: "needs_render",
    });
  }
  const authUrl = await startSignIn(BUCKET_NAME, returnTo, { kind: "publish", projectId, segmentIds: chosen.map((s) => s.segmentId) });
  return json(200, { authUrl });
}

async function startResume(projectId: string, body: Record<string, unknown>) {
  const returnTo = safeReturnTo(body.returnTo);
  if (!returnTo) return json(400, { error: "returnTo must be a page of this app" });
  const project = await loadProject(projectId);
  const summary = project?.youtubePublishJob;
  if (!project || !summary) return json(404, { error: "Nothing to resume" });
  if (isLive(summary)) return json(409, { error: "It's still uploading" });
  if (summary.status === "completed") return json(409, { error: "Everything is already up" });
  const authUrl = await startSignIn(BUCKET_NAME, returnTo, { kind: "resume", projectId, jobId: summary.jobId });
  return json(200, { authUrl });
}

async function cancel(projectId: string) {
  const project = await loadProject(projectId);
  const summary = project?.youtubePublishJob;
  if (!summary || !ACTIVE.has(summary.status)) return json(409, { error: "Nothing is uploading" });
  await updateSummary(doc, PROJECTS_TABLE, projectId, summary.jobId, { status: "cancelled", message: "Cancelled. Parts already uploaded stay on YouTube." });
  return json(200, { ok: true });
}

async function startWorker(projectId: string, jobId: string, token: string, tokenExpiresAt: number) {
  // The access token travels only in the invocation: it is never stored
  await lambda.send(
    new InvokeCommand({ FunctionName: WORKER, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ projectId, jobId, token, tokenExpiresAt })) }),
  );
}

async function oauthCallback(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  const q = event.queryStringParameters ?? {};
  const state = q.state ? await consumeState(BUCKET_NAME, q.state) : null;
  if (!state) return json(400, { error: "This sign-in link expired or was already used. Start again from Qlio." });
  const back = (result: string, detail?: string) => redirect(withParams(state.returnTo, { youtube: result, ...(detail ? { youtubeError: detail.slice(0, 160) } : {}) }));
  if (q.error) return back("error", q.error === "access_denied" ? "You didn't allow access, so nothing was uploaded." : q.error);
  if (!q.code) return back("error", "Google didn't send a sign-in code.");
  let token: string | null = null;
  try {
    const tokens = await exchangeCode(q.code);
    token = tokens.access_token;
    const granted = (tokens.scope ?? "").split(" ");
    if (!YOUTUBE_SCOPES.every((s) => granted.includes(s))) {
      await revoke(token);
      return back("error", "Uploading needs every permission on the Google screen.");
    }
    const tokenExpiresAt = Date.now() + (tokens.expires_in || 3600) * 1000;
    const channel = await getMyChannel(token);
    const { purpose } = state;
    const project = await loadProject(purpose.projectId);
    if (!project) throw new Error("The cut no longer exists");
    if (isLive(project.youtubePublishJob)) throw new Error("This cut is already uploading");

    if (purpose.kind === "resume") {
      const summary = project.youtubePublishJob;
      if (!summary || summary.jobId !== purpose.jobId) throw new Error("A newer upload replaced this one");
      const detail = await readDetail(BUCKET_NAME, summary.detailKey);
      if (!detail) throw new Error("The upload's details are gone; publish again");
      if (detail.channelId !== channel.channelId) throw new Error(`Sign in with the channel this upload started on (${summary.channelTitle})`);
      for (const s of detail.scenes) if (s.status !== "uploaded") s.status = "pending";
      await writeDetail(BUCKET_NAME, summary.detailKey, detail);
      await updateSummary(doc, PROJECTS_TABLE, purpose.projectId, summary.jobId, { status: "queued", message: null, heartbeatAt: new Date().toISOString(), ...tally(detail) });
      await startWorker(purpose.projectId, summary.jobId, token, tokenExpiresAt);
      return back("publishing");
    }

    // A new upload: the parts as exported right now
    const ready = await readiness(project);
    const wanted = new Set(purpose.segmentIds);
    const chosen = ready.scenes.filter((s) => wanted.has(s.segmentId));
    if (!chosen.length) throw new Error("Those parts are no longer in the cut");
    if (chosen.some((s) => !s.current)) throw new Error("A part changed since it was exported. Export again, then publish.");
    const jobId = randomUUID();
    const now = new Date().toISOString();
    const key = detailKey(purpose.projectId, jobId);
    // Metadata by the series rules: "Ep N: Hook | Title", episode numbers from the full cut
    const built = await seriesMetadataForCut({
      bucket: BUCKET_NAME,
      asset: ready.asset,
      titleName: ready.series,
      vertical: ready.vertical,
      parts: chosen.map((s) => ({ segmentId: s.segmentId, part: s.part, title: s.title, startTime: s.startTime, endTime: s.endTime, durationSec: s.duration })),
      metadata: ready.metadata,
    });
    const scenes: PublishScene[] = chosen.map((s) => ({
      segmentId: s.segmentId,
      part: s.part,
      video: (() => {
        const b = built.parts.find((x) => x.part === s.part)!;
        return { title: b.title, description: b.description, tags: b.tags, categoryId: b.categoryId };
      })(),
      title: s.title,
      duration: s.duration,
      isShort: s.isShort,
      render: s.render!,
      thumbnailKey: s.thumbnailKey,
      status: "pending",
    }));
    const detail: PublishJobDetail = { jobId, projectId: purpose.projectId, channelId: channel.channelId, options: { ...DEFAULT_PUBLISH_OPTIONS, categoryId: built.categoryId, playlist: { mode: "create", title: built.playlistTitle } }, series: ready.series, language: ready.language, playlistId: null, scenes };
    await writeDetail(BUCKET_NAME, key, detail);
    const summary: PublishJobSummary = {
      jobId,
      status: "queued",
      channelId: channel.channelId,
      channelTitle: channel.title,
      ...tally(detail),
      createdAt: now,
      updatedAt: now,
      heartbeatAt: now,
      playlistUrl: null,
      message: null,
      detailKey: key,
    };
    await doc.send(new UpdateCommand({ TableName: PROJECTS_TABLE, Key: { projectId: purpose.projectId }, UpdateExpression: "SET youtubePublishJob = :j", ExpressionAttributeValues: { ":j": summary } }));
    await startWorker(purpose.projectId, jobId, token, tokenExpiresAt);
    return back("publishing");
  } catch (err) {
    console.error("[youtube] sign-in callback failed:", (err as Error).message);
    if (token) await revoke(token);
    return back("error", (err as Error).message);
  }
}
