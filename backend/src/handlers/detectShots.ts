/**
 * Find the camera cuts in a title: build (or reuse) the 360p reframe proxy,
 * scan it with FFmpeg's scene score, store shots/{assetId}.json. Started with
 * the Story Map once a transcript is ready, or from the app.
 *
 * Also serves the proxy's slice workers: ensureReframeProxy fans long sources
 * out to this same Lambda with { isProxyChunk }.
 */
import { Handler } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import { LambdaClient } from "@aws-sdk/client-lambda";
import { spawn } from "child_process";
import { ensureReframeProxy, runProxyChunk, type ProxyChunkPayload } from "../services/reframe-proxy";
import { cleanCuts, loudnessArgs, parseLoudness, parseSceneOutput, sceneDetectArgs, SHOTS_VERSION } from "../services/shots/detect";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { saveShots } from "../services/shots/store";

const docClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3 = new S3Client({});
const lambda = new LambdaClient({});
const TABLE_NAME = process.env.TABLE_NAME!;
const BUCKET = process.env.BUCKET_NAME!;
const FFMPEG_PATH = process.env.FFMPEG_PATH || "/opt/bin/ffmpeg";
/** Leave time to record a failure before Lambda stops us. */
const RESERVE_MS = 45_000;

async function setStatus(assetId: string, fields: Record<string, unknown>) {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = { ":u": new Date().toISOString() };
  const sets = ["shotsUpdatedAt = :u"];
  Object.entries(fields).forEach(([k, v], i) => {
    names[`#f${i}`] = k;
    values[`:v${i}`] = v;
    sets.push(`#f${i} = :v${i}`);
  });
  await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { assetId },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ConditionExpression: "attribute_exists(assetId)",
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    }),
  );
}

function runScan(url: string, timeoutMs: number, args = sceneDetectArgs(url)): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG_PATH, args);
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("The scan ran out of time"));
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d.toString()));
    child.stderr.on("data", (d) => (err = (err + d.toString()).slice(-4000)));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      code === 0 ? resolve(out) : reject(new Error(`ffmpeg exited ${code}: ${err.slice(-600)}`));
    });
  });
}

export const handler: Handler = async (event, context) => {
  if (event?.isProxyChunk) {
    return runProxyChunk(s3, event as ProxyChunkPayload, context.getRemainingTimeInMillis());
  }
  const assetId = String(event?.assetId ?? "");
  const res = await docClient.send(new GetCommand({ TableName: TABLE_NAME, Key: { assetId } }));
  const asset = res.Item;
  if (!asset) return { assetId, skipped: "no such title" };
  if (typeof asset.key !== "string" || !asset.key) return { assetId, skipped: "no source video" };
  if (!event.force && asset.shotsStatus === "ready" && Number(asset.shotsVersion) >= SHOTS_VERSION) {
    return { assetId, skipped: "already detected" };
  }

  await setStatus(assetId, { shotsStatus: "building" });
  const deadlineAt = Date.now() + context.getRemainingTimeInMillis() - RESERVE_MS;
  try {
    const proxy = await ensureReframeProxy({
      s3,
      lambda,
      bucket: BUCKET,
      assetId,
      rawKey: asset.key,
      selfFunctionName: context.functionName,
      deadlineAt,
      onHeartbeat: () => setStatus(assetId, { shotsStatus: "building" }),
    });
    const started = Date.now();
    const output = await runScan(proxy.url, Math.max(30_000, deadlineAt - Date.now()));
    const duration = proxy.durationSec ?? Number(asset.duration) ?? 0;
    const cuts = cleanCuts(parseSceneOutput(output), proxy.fps, duration);
    // Loudness of every second, from the master's audio (the proxy has none)
    let loudness: number[] | undefined;
    try {
      const src = await getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: asset.key }), { expiresIn: 3600 });
      loudness = parseLoudness(await runScan(src, Math.max(30_000, deadlineAt - Date.now()), loudnessArgs(src)));
    } catch (err) {
      console.warn(`[Shots] ${assetId}: no loudness curve:`, err);
    }
    await saveShots(BUCKET, { version: SHOTS_VERSION, assetId, createdAt: new Date().toISOString(), fps: proxy.fps, cuts, loudness });
    await setStatus(assetId, { shotsStatus: "ready", shotsVersion: SHOTS_VERSION, shotCount: cuts.length + 1 });
    console.log(`[Shots] ${assetId}: ${cuts.length} cuts in ${Math.round((Date.now() - started) / 1000)}s (proxy ${proxy.reused ? "reused" : "built"})`);
    return { assetId, cuts: cuts.length };
  } catch (err) {
    console.error(`[Shots] ${assetId} failed:`, err);
    await setStatus(assetId, { shotsStatus: "failed", shotsError: String(err instanceof Error ? err.message : err).slice(0, 400) });
    return { assetId, error: String(err) };
  }
};
