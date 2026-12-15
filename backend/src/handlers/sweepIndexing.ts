/**
 * Safety net for TwelveLabs indexing. Titles normally become READY when
 * TwelveLabs calls our webhook; if a call never arrives (a webhook registered
 * against another environment's URL, a dropped delivery), the title sits in
 * INDEXING or SPLIT_COMPLETE forever. Every 10 minutes this asks TwelveLabs
 * about unfinished tasks directly and finishes them with the webhook's own code.
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { TwelveLabs } from "twelvelabs-js";
import { handleChunkCompletion, handleSingleVideoCompletion } from "./processWebhook";

const docClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const secrets = new SecretsManagerClient({});
const TABLE_NAME = process.env.TABLE_NAME!;
const SECRET_ARN = process.env.SECRET_ARN!;
/** Leave the webhook a head start before checking ourselves. */
const QUIET_MS = 10 * 60 * 1000;
const WAITING = ["INDEXING", "SPLIT_COMPLETE"];

interface Chunk {
  chunkIndex: number;
  taskId?: string;
  videoId?: string;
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
        FilterExpression: "#s IN (:a, :b)",
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: { ":a": WAITING[0], ":b": WAITING[1] },
        ProjectionExpression: "assetId, #s, chunks, twelveLabsTaskId, twelveLabsVideoId, updatedAt",
        ExclusiveStartKey: start,
      }),
    );
    waiting.push(...(res.Items ?? []));
    start = res.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (start);

  const finished: string[] = [];
  for (const asset of waiting) {
    const assetId = String(asset.assetId);
    if (Date.now() - Date.parse(String(asset.updatedAt ?? "")) < QUIET_MS) continue;
    try {
      const chunks = (Array.isArray(asset.chunks) ? asset.chunks : []) as Chunk[];
      if (chunks.length) {
        for (const chunk of chunks.filter((c) => c.taskId && !c.videoId)) {
          const task = await client.tasks.retrieve(chunk.taskId!);
          if (task.status === "ready" && task.videoId) {
            console.log(`[Sweep] ${assetId} chunk ${chunk.chunkIndex}: ready (webhook never came)`);
            await handleChunkCompletion({ assetId, chunkIndex: chunk.chunkIndex }, task.videoId, chunk.taskId!);
            finished.push(`${assetId}#${chunk.chunkIndex}`);
          } else if (task.status === "failed") {
            console.warn(`[Sweep] ${assetId} chunk ${chunk.chunkIndex}: TwelveLabs task failed`);
          }
        }
      } else if (typeof asset.twelveLabsTaskId === "string") {
        const task = await client.tasks.retrieve(asset.twelveLabsTaskId);
        if (task.status === "ready") {
          console.log(`[Sweep] ${assetId}: ready (webhook never came)`);
          await handleSingleVideoCompletion(assetId, task.videoId ?? String(asset.twelveLabsVideoId ?? ""));
          finished.push(assetId);
        }
      }
    } catch (err) {
      console.warn(`[Sweep] ${assetId}:`, err);
    }
  }
  console.log(`[Sweep] ${waiting.length} waiting, finished ${finished.length}`);
  return { waiting: waiting.length, finished };
};
