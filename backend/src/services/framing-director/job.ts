/**
 * The script-aware framing trial for one cut: start it, run it (async, in the
 * framing Lambda), and read it back with signed before/after stills.
 * Stored on the project as `framingTrial`; segments are never changed here.
 */
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { HeadObjectCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { proxyKeyForAsset } from "../reframe-proxy";
import { loadStoryMap } from "../story-map/store";
import { DIRECTOR_VERSION, runDirector, type DirectorSegment, type Keyframe, type TrialShot } from "./director";

const s3 = new S3Client({});

export interface FramingTrial {
  version: number;
  status: "running" | "ready" | "failed";
  startedAt: string;
  finishedAt?: string;
  error?: string;
  shotsChecked?: number;
  shotsChanged?: number;
  segments?: Record<string, { previous: Keyframe[]; next: Keyframe[] }>;
  shots?: TrialShot[];
}

const STALE_MS = 20 * 60 * 1000;

export async function startDirector(p: {
  docClient: DynamoDBDocumentClient;
  lambda: LambdaClient;
  projectsTable: string;
  assetsTable: string;
  bucket: string;
  functionName: string;
  projectId: string;
}): Promise<{ status: number; body: unknown }> {
  const project = (await p.docClient.send(new GetCommand({ TableName: p.projectsTable, Key: { projectId: p.projectId } }))).Item;
  if (!project) return { status: 404, body: { error: "Project not found" } };
  const running = project.framingTrial as FramingTrial | undefined;
  if (running?.status === "running" && Date.now() - Date.parse(running.startedAt) < STALE_MS) {
    return { status: 202, body: { framingTrial: running } };
  }
  const segments = (project.segments ?? []) as Array<{ framing?: { keyframes?: unknown[] } }>;
  if (!segments.some((s) => s.framing?.keyframes?.length)) {
    return { status: 409, body: { error: "Run framing on this cut first, then try script-aware framing." } };
  }
  const hasProxy = await s3
    .send(new HeadObjectCommand({ Bucket: p.bucket, Key: proxyKeyForAsset(String(project.assetId)) }))
    .then(() => true)
    .catch(() => false);
  if (!hasProxy) return { status: 409, body: { error: "Run framing on this cut first, then try script-aware framing." } };

  const trial: FramingTrial = { version: DIRECTOR_VERSION, status: "running", startedAt: new Date().toISOString() };
  await p.docClient.send(
    new UpdateCommand({
      TableName: p.projectsTable,
      Key: { projectId: p.projectId },
      UpdateExpression: "SET framingTrial = :t",
      ExpressionAttributeValues: { ":t": trial },
    }),
  );
  await p.lambda.send(
    new InvokeCommand({
      FunctionName: p.functionName,
      InvocationType: "Event",
      Payload: Buffer.from(JSON.stringify({ isDirectorJob: true, projectId: p.projectId })),
    }),
  );
  return { status: 202, body: { framingTrial: trial } };
}

export async function executeDirector(p: {
  docClient: DynamoDBDocumentClient;
  projectsTable: string;
  assetsTable: string;
  bucket: string;
  projectId: string;
}): Promise<void> {
  const save = (trial: FramingTrial) =>
    p.docClient.send(
      new UpdateCommand({
        TableName: p.projectsTable,
        Key: { projectId: p.projectId },
        UpdateExpression: "SET framingTrial = :t",
        ExpressionAttributeValues: { ":t": trial },
      }),
    );
  const project = (await p.docClient.send(new GetCommand({ TableName: p.projectsTable, Key: { projectId: p.projectId } }))).Item;
  if (!project) return;
  const startedAt = (project.framingTrial as FramingTrial | undefined)?.startedAt ?? new Date().toISOString();
  try {
    const assetId = String(project.assetId);
    const map = await loadStoryMap(p.bucket, assetId);
    const segments: DirectorSegment[] = ((project.segments ?? []) as Array<{
      id: string;
      startTime: number;
      endTime: number;
      framing?: { keyframes?: Keyframe[] };
    }>)
      .filter((s) => s.framing?.keyframes?.length)
      .map((s) => ({ id: s.id, startTime: s.startTime, endTime: s.endTime, keyframes: s.framing!.keyframes! }));
    const result = await runDirector({
      bucket: p.bucket,
      proxyKey: proxyKeyForAsset(assetId),
      projectId: p.projectId,
      segments,
      sentences: (map?.sentences ?? []).map((s) => ({ start: s.start, end: s.end, text: s.text })),
      cast: (map?.characters ?? []).map((c) => `${c.name}: ${c.description}`.slice(0, 140)),
    });
    const checked = result.shots.filter((s) => s.why !== "not checked").length;
    if (!checked) throw new Error("The framing model didn't answer (SporeLabs may be out of funds). Try again later.");
    await save({
      version: DIRECTOR_VERSION,
      status: "ready",
      startedAt,
      finishedAt: new Date().toISOString(),
      shotsChecked: checked,
      shotsChanged: result.shots.filter((s) => s.changed).length,
      segments: result.segments,
      shots: result.shots,
    });
  } catch (err) {
    console.error("[Director] failed:", err);
    await save({
      version: DIRECTOR_VERSION,
      status: "failed",
      startedAt,
      finishedAt: new Date().toISOString(),
      error: err instanceof Error ? err.message.slice(0, 300) : "Script-aware framing failed",
    });
  }
}

/** The trial with each changed shot's before/after still signed for an hour. */
export async function directorStatus(p: {
  docClient: DynamoDBDocumentClient;
  projectsTable: string;
  bucket: string;
  projectId: string;
}): Promise<{ status: number; body: unknown }> {
  const project = (await p.docClient.send(
    new GetCommand({ TableName: p.projectsTable, Key: { projectId: p.projectId }, ProjectionExpression: "framingTrial" }),
  )).Item;
  const trial = project?.framingTrial as FramingTrial | undefined;
  if (!trial) return { status: 200, body: { framingTrial: null } };
  if (trial.status === "running" && Date.now() - Date.parse(trial.startedAt) > STALE_MS) {
    return { status: 200, body: { framingTrial: { ...trial, status: "failed", error: "It stopped before finishing. Try again." } } };
  }
  const shots = await Promise.all(
    (trial.shots ?? []).map(async (s) => ({
      ...s,
      stillUrl: s.stillKey
        ? await getSignedUrl(s3, new GetObjectCommand({ Bucket: p.bucket, Key: s.stillKey }), { expiresIn: 3600 })
        : undefined,
    })),
  );
  return { status: 200, body: { framingTrial: { ...trial, shots } } };
}
