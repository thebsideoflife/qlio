/**
 * Write the runbook for one title from its Story Map (and, for the first
 * episode of a series, the series runbook). Started when a Story Map is built,
 * or from the app (POST /assets/{assetId}/title-runbook). Event: { assetId, force? }.
 *
 * Runs one at a time (reserved concurrency 1): runbooks share one index file,
 * and two writers at once would overwrite each other.
 */
import { Handler } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { loadStoryMap } from "../services/story-map/store";
import { writeTitleRunbook } from "../services/runbooks/title";

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE_NAME = process.env.TABLE_NAME!;
const BUCKET = process.env.BUCKET_NAME!;

async function setStatus(assetId: string, fields: Record<string, unknown>) {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = { ":u": new Date().toISOString() };
  const sets = ["titleRunbookUpdatedAt = :u"];
  Object.entries(fields).forEach(([k, v], i) => {
    names[`#f${i}`] = k;
    values[`:v${i}`] = v ?? null;
    sets.push(`#f${i} = :v${i}`);
  });
  await doc.send(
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

/** The series this title belongs to: its parent, or itself when other titles point at it. */
async function seriesIdOf(asset: Record<string, unknown>): Promise<string | null> {
  if (typeof asset.parentTitleId === "string" && asset.parentTitleId) return asset.parentTitleId;
  const res = await doc.send(
    new ScanCommand({
      TableName: TABLE_NAME,
      FilterExpression: "parentTitleId = :id",
      ExpressionAttributeValues: { ":id": asset.assetId },
      ProjectionExpression: "assetId",
    }),
  );
  return res.Items?.length ? String(asset.assetId) : null;
}

export const handler: Handler<{ assetId: string; force?: boolean }> = async (event) => {
  const { assetId } = event;
  const asset = (await doc.send(new GetCommand({ TableName: TABLE_NAME, Key: { assetId } }))).Item;
  if (!asset) return { assetId, skipped: "no such title" };
  const map = await loadStoryMap(BUCKET, assetId);
  if (!map) {
    await setStatus(assetId, { titleRunbookStatus: "failed", titleRunbookError: "Build the Story Map first" });
    return { assetId, skipped: "no story map" };
  }
  if (!event.force && asset.titleRunbookStatus === "ready" && asset.titleRunbookStoryMapAt === map.createdAt) {
    return { assetId, skipped: "already written for this Story Map" };
  }
  await setStatus(assetId, { titleRunbookStatus: "building", titleRunbookError: null });
  try {
    const result = await writeTitleRunbook(
      BUCKET,
      {
        assetId,
        title: String(asset.title || asset.originalName || "Untitled"),
        category: typeof asset.category === "string" ? asset.category : null,
        showInfo: (asset.showInfo as Record<string, unknown>) ?? null,
        seriesId: await seriesIdOf(asset),
      },
      map,
    );
    await setStatus(assetId, {
      titleRunbookStatus: "ready",
      titleRunbookId: result.runbookId,
      titleRunbookVersion: result.version,
      titleRunbookStoryMapAt: map.createdAt,
    });
    const kept = result.guide.parts.filter((p) => p.keep).length;
    console.log(
      `[TitleRunbook] ${assetId}: ${kept}/${result.guide.parts.length} parts kept, ${result.guide.cliffhangers.length} cliffhangers, ` +
        `${result.guide.mustKeep.length} must-keeps; v${result.version}${result.live ? " live" : " draft"}` +
        `${result.series?.created ? `; wrote series runbook ${result.series.runbookId}` : ""}; repairs: ${result.repairs.join(" | ") || "none"}`,
    );
    return { assetId, ...result, guide: undefined };
  } catch (err) {
    console.error(`[TitleRunbook] ${assetId} failed:`, err);
    await setStatus(assetId, { titleRunbookStatus: "failed", titleRunbookError: (err instanceof Error ? err.message : String(err)).slice(0, 500) });
    return { assetId, error: String(err) };
  }
};
