/**
 * Build the Story Map for one title: read the whole script once with Claude
 * and store the story units every cut works from. Started after transcription
 * (and on demand from the app). Event: { assetId, force? }.
 */
import { Handler } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { parseTranscriptJson } from "../utils/transcript-format";
import { buildStoryMap, StoryMapError } from "../services/story-map/build";
import { saveStoryMap } from "../services/story-map/store";
import { STORY_MAP_VERSION } from "../services/story-map/types";
import { SHOTS_VERSION } from "../services/shots/detect";
import type { Word } from "../services/story-map/sentences";

const docClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3 = new S3Client({});
const lambdaClient = new LambdaClient({});
const TABLE_NAME = process.env.TABLE_NAME!;
const BUCKET = process.env.BUCKET_NAME!;
/** A build that has been "building" this long died (timeout) and may be restarted. */
const STALE_BUILD_MS = 20 * 60 * 1000;

async function setStatus(assetId: string, fields: Record<string, unknown>, remove: string[] = []) {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = { ":u": new Date().toISOString() };
  const sets = ["storyMapUpdatedAt = :u"];
  Object.entries(fields).forEach(([k, v], i) => {
    names[`#f${i}`] = k;
    values[`:v${i}`] = v;
    sets.push(`#f${i} = :v${i}`);
  });
  await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { assetId },
      UpdateExpression: `SET ${sets.join(", ")}${remove.length ? ` REMOVE ${remove.join(", ")}` : ""}`,
      ConditionExpression: "attribute_exists(assetId)",
      ...(Object.keys(names).length ? { ExpressionAttributeNames: names } : {}),
      ExpressionAttributeValues: values,
    }),
  );
}

async function loadWords(transcriptionUrl: string): Promise<Word[]> {
  const [, , bucket, ...rest] = transcriptionUrl.split("/");
  const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: rest.join("/") }));
  const parsed = parseTranscriptJson(JSON.parse(await res.Body!.transformToString()));
  if (parsed.kind === "original") return parsed.words;
  return parsed.lines.flatMap((l) => l.words);
}

export const handler: Handler<{ assetId: string; force?: boolean }> = async (event) => {
  const { assetId } = event;
  const res = await docClient.send(new GetCommand({ TableName: TABLE_NAME, Key: { assetId } }));
  const asset = res.Item;
  if (!asset) return { assetId, skipped: "no such title" };
  if (typeof asset.transcriptionUrl !== "string" || !asset.transcriptionUrl.startsWith("s3://")) {
    await setStatus(assetId, { storyMapStatus: "failed", storyMapError: "This title has no transcript yet" });
    return { assetId, skipped: "no transcript" };
  }
  const building =
    asset.storyMapStatus === "building" &&
    Date.now() - Date.parse(String(asset.storyMapUpdatedAt ?? "")) < STALE_BUILD_MS;
  if (!event.force && (building || (asset.storyMapStatus === "ready" && Number(asset.storyMapVersion) >= STORY_MAP_VERSION))) {
    return { assetId, skipped: building ? "already building" : "already built" };
  }

  await setStatus(assetId, { storyMapStatus: "building" }, ["storyMapError"]);
  // Camera cuts sharpen the map's edges; find them alongside (skipped if done)
  if (
    process.env.SHOTS_FUNCTION_NAME &&
    asset.shotsStatus !== "building" &&
    (asset.shotsStatus !== "ready" || Number(asset.shotsVersion) < SHOTS_VERSION)
  ) {
    await lambdaClient
      .send(new InvokeCommand({ FunctionName: process.env.SHOTS_FUNCTION_NAME, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ assetId })) }))
      .catch((err) => console.warn(`[StoryMap] could not start cut detection for ${assetId}:`, err));
  }
  try {
    const words = await loadWords(asset.transcriptionUrl);
    const lastWordEnd = words.reduce((m, w) => Math.max(m, w.end), 0);
    const map = await buildStoryMap({
      assetId,
      title: String(asset.title || asset.originalName || "Untitled"),
      duration: Number(asset.duration) > 0 ? Number(asset.duration) : lastWordEnd,
      category: typeof asset.category === "string" ? asset.category : null,
      showInfo: asset.showInfo ?? null,
      words,
    });
    await saveStoryMap(BUCKET, map);
    await setStatus(assetId, {
      storyMapStatus: "ready",
      storyMapVersion: map.version,
      storyMapUnits: map.units.length,
      storyMapModel: map.model,
    });
    // The title's runbook is written from the new map
    if (process.env.TITLE_RUNBOOK_FUNCTION_NAME) {
      await lambdaClient
        .send(new InvokeCommand({ FunctionName: process.env.TITLE_RUNBOOK_FUNCTION_NAME, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ assetId })) }))
        .catch((err) => console.warn(`[StoryMap] could not start the title runbook for ${assetId}:`, err));
    }
    return { assetId, units: map.units.length, repairs: map.repairs.length };
  } catch (err) {
    console.error(`[StoryMap] ${assetId} failed:`, err);
    const message = err instanceof StoryMapError ? err.message : `The read failed: ${err instanceof Error ? err.message : String(err)}`;
    await setStatus(assetId, { storyMapStatus: "failed", storyMapError: message.slice(0, 500) });
    return { assetId, error: message };
  }
};
