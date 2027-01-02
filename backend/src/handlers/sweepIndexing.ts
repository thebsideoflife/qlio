/**
 * Safety net for TwelveLabs indexing. Titles normally become READY when
 * TwelveLabs calls our webhook; if a call never arrives (a webhook registered
 * against another environment's URL, a dropped delivery), the title sits in
 * INDEXING or SPLIT_COMPLETE forever. Every 10 minutes this asks TwelveLabs
 * about unfinished tasks directly and finishes them with the webhook's own code.
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { TwelveLabs } from "twelvelabs-js";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { handleChunkCompletion, handleSingleVideoCompletion } from "./processWebhook";

const docClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const secrets = new SecretsManagerClient({});
const TABLE_NAME = process.env.TABLE_NAME!;
const SECRET_ARN = process.env.SECRET_ARN!;
const CHUNK_TASKS_TABLE = process.env.CHUNK_TASKS_TABLE;
const START_INDEXING = process.env.START_INDEXING_FUNCTION_NAME;
const BUCKET = process.env.BUCKET_NAME;
const lambda = new LambdaClient({});
/** Leave the webhook a head start before checking ourselves. */
const QUIET_MS = 10 * 60 * 1000;
const WAITING = ["INDEXING", "SPLIT_COMPLETE", "SPLITTING"];
/** The split runs in one 15-minute Lambda; long after that, it has stopped. */
const SPLIT_STALE_MS = 45 * 60 * 1000;
/** Tries per indexing task (TwelveLabs sometimes fails a task that goes through on a second try). */
const MAX_INDEX_RETRIES = 2;

const keyOf = (s3Url: unknown) => (typeof s3Url === "string" ? s3Url.replace(/^s3:\/\/[^/]+\//, "") : "");

async function restartIndexing(key: string): Promise<boolean> {
  if (!START_INDEXING || !BUCKET || !key) return false;
  await lambda.send(
    new InvokeCommand({
      FunctionName: START_INDEXING,
      InvocationType: "Event",
      Payload: Buffer.from(JSON.stringify({ Records: [{ s3: { bucket: { name: BUCKET }, object: { key } } }] })),
    }),
  );
  return true;
}

async function markFailed(assetId: string, status: "SPLIT_FAILED" | "INDEX_FAILED", error: string): Promise<void> {
  await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { assetId },
      UpdateExpression: "SET #s = :s, #e = :e, updatedAt = :u",
      ExpressionAttributeNames: { "#s": "status", "#e": "error" },
      ExpressionAttributeValues: { ":s": status, ":e": error, ":u": new Date().toISOString() },
    }),
  );
}

async function bumpRetry(assetId: string, field: string): Promise<void> {
  await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { assetId },
      UpdateExpression: "SET indexRetries.#f = if_not_exists(indexRetries.#f, :z) + :one, updatedAt = :u",
      ExpressionAttributeNames: { "#f": field },
      ExpressionAttributeValues: { ":z": 0, ":one": 1, ":u": new Date().toISOString() },
    }),
  ).catch(async () => {
    // No indexRetries map yet
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: { assetId },
        UpdateExpression: "SET indexRetries = :m, updatedAt = :u",
        ExpressionAttributeValues: { ":m": { [field]: 1 }, ":u": new Date().toISOString() },
      }),
    );
  });
}

interface Chunk {
  chunkIndex: number;
  taskId?: string;
  videoId?: string;
  s3Key?: string;
}

/** Chunk tasks as the webhook records them: taskId → asset and chunk. */
async function chunkTasksByAsset(): Promise<Map<string, Array<{ taskId: string; chunkIndex: number; createdAt: string }>>> {
  const out = new Map<string, Array<{ taskId: string; chunkIndex: number; createdAt: string }>>();
  if (!CHUNK_TASKS_TABLE) return out;
  let start: Record<string, unknown> | undefined;
  do {
    const res = await docClient.send(new ScanCommand({ TableName: CHUNK_TASKS_TABLE, ExclusiveStartKey: start }));
    for (const t of res.Items ?? []) {
      const list = out.get(String(t.assetId)) ?? [];
      list.push({ taskId: String(t.taskId), chunkIndex: Number(t.chunkIndex), createdAt: String(t.createdAt ?? "") });
      out.set(String(t.assetId), list);
    }
    start = res.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (start);
  return out;
}

export const handler = async () => {
  const apiKey = (await secrets.send(new GetSecretValueCommand({ SecretId: SECRET_ARN }))).SecretString;
  if (!apiKey) throw new Error("TwelveLabs API key not found");
  const client = new TwelveLabs({ apiKey });

  const waiting: Record<string, unknown>[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const res = await docClient.send(
      new ScanCommand({
        TableName: TABLE_NAME,
        FilterExpression: "#s IN (:a, :b, :c)",
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: { ":a": WAITING[0], ":b": WAITING[1], ":c": WAITING[2] },
        ProjectionExpression: "assetId, #s, chunks, twelveLabsTaskId, twelveLabsVideoId, updatedAt, s3VideoUrl, splitStartedAt, splitAttempts, indexRetries",
        ExclusiveStartKey: start,
      }),
    );
    waiting.push(...(res.Items ?? []));
    start = res.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (start);

  const finished: string[] = [];
  const restarted: string[] = [];
  const tasks: Awaited<ReturnType<typeof chunkTasksByAsset>> = waiting.some((a) => Array.isArray(a.chunks) && a.chunks.length)
    ? await chunkTasksByAsset()
    : new Map();
  for (const asset of waiting) {
    const assetId = String(asset.assetId);
    if (Date.now() - Date.parse(String(asset.updatedAt ?? "")) < QUIET_MS) continue;
    try {
      const retries = (asset.indexRetries ?? {}) as Record<string, number>;
      // A split that stopped (the Lambda timed out or crashed): try it once more, then say it failed
      if (asset.status === "SPLITTING") {
        const since = Date.parse(String(asset.splitStartedAt ?? asset.updatedAt ?? ""));
        if (!(Date.now() - since > SPLIT_STALE_MS)) continue;
        const attempts = Number(asset.splitAttempts ?? 0);
        if (attempts < 1 && (await restartIndexing(keyOf(asset.s3VideoUrl)))) {
          await docClient.send(
            new UpdateCommand({
              TableName: TABLE_NAME,
              Key: { assetId },
              UpdateExpression: "SET splitAttempts = :n, updatedAt = :u",
              ExpressionAttributeValues: { ":n": attempts + 1, ":u": new Date().toISOString() },
            }),
          );
          console.log(`[Sweep] ${assetId}: split stalled; restarted`);
          restarted.push(assetId);
        } else {
          await markFailed(assetId, "SPLIT_FAILED", "Splitting the video stopped before it finished. Try again, or re-upload the file.");
          console.warn(`[Sweep] ${assetId}: split stalled twice; marked failed`);
        }
        continue;
      }
      const chunks = (Array.isArray(asset.chunks) ? asset.chunks : []) as Chunk[];
      if (chunks.length) {
        for (const chunk of chunks.filter((c) => !c.videoId)) {
          // The newest task for this chunk, from the chunk or the task table
          const known = (tasks.get(assetId) ?? []).filter((t) => t.chunkIndex === chunk.chunkIndex).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          const taskId = chunk.taskId ?? known[0]?.taskId;
          if (!taskId) {
            // Indexing never started for this chunk: start it again
            if (START_INDEXING && BUCKET && chunk.s3Key) {
              await lambda.send(
                new InvokeCommand({
                  FunctionName: START_INDEXING,
                  InvocationType: "Event",
                  Payload: Buffer.from(JSON.stringify({ Records: [{ s3: { bucket: { name: BUCKET }, object: { key: chunk.s3Key } } }] })),
                }),
              );
              console.log(`[Sweep] ${assetId} chunk ${chunk.chunkIndex}: no indexing task; restarted`);
              restarted.push(`${assetId}#${chunk.chunkIndex}`);
            }
            continue;
          }
          const task = await client.tasks.retrieve(taskId);
          if (task.status === "ready" && task.videoId) {
            console.log(`[Sweep] ${assetId} chunk ${chunk.chunkIndex}: ready (webhook never came)`);
            await handleChunkCompletion({ assetId, chunkIndex: chunk.chunkIndex }, task.videoId, taskId);
            finished.push(`${assetId}#${chunk.chunkIndex}`);
          } else if (task.status === "failed") {
            const field = `chunk${chunk.chunkIndex}`;
            if ((retries[field] ?? 0) < MAX_INDEX_RETRIES && chunk.s3Key && (await restartIndexing(chunk.s3Key))) {
              await bumpRetry(assetId, field);
              console.warn(`[Sweep] ${assetId} chunk ${chunk.chunkIndex}: TwelveLabs task failed; retrying`);
              restarted.push(`${assetId}#${chunk.chunkIndex}`);
            } else {
              await markFailed(assetId, "INDEX_FAILED", `Indexing part ${chunk.chunkIndex + 1} of the video failed at TwelveLabs. Try again.`);
              console.warn(`[Sweep] ${assetId} chunk ${chunk.chunkIndex}: failed after retries; marked failed`);
              break;
            }
          }
        }
      } else if (typeof asset.twelveLabsTaskId === "string") {
        const task = await client.tasks.retrieve(asset.twelveLabsTaskId);
        if (task.status === "ready") {
          console.log(`[Sweep] ${assetId}: ready (webhook never came)`);
          await handleSingleVideoCompletion(assetId, task.videoId ?? String(asset.twelveLabsVideoId ?? ""));
          finished.push(assetId);
        } else if (task.status === "failed") {
          if ((retries.video ?? 0) < MAX_INDEX_RETRIES && (await restartIndexing(keyOf(asset.s3VideoUrl)))) {
            await bumpRetry(assetId, "video");
            console.warn(`[Sweep] ${assetId}: TwelveLabs task failed; retrying`);
            restarted.push(assetId);
          } else {
            await markFailed(assetId, "INDEX_FAILED", "Indexing the video failed at TwelveLabs. Try again.");
          }
        }
      }
    } catch (err) {
      console.warn(`[Sweep] ${assetId}:`, err);
    }
  }
  console.log(`[Sweep] ${waiting.length} waiting, finished ${finished.length}, restarted ${restarted.length}`);
  return { waiting: waiting.length, finished, restarted };
};
