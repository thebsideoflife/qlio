/**
 * Delivery metadata (per scene: titles, descriptions, AEO, thumbnail picks)
 * lives in S3, not on the project row. A long cut's metadata outgrows
 * DynamoDB's 400 KB item limit ("Item size to update has exceeded the maximum
 * allowed size"), which failed every generation on a 48-scene cut.
 *
 *   project-data/{projectId}/segment-metadata-{stamp}.json   the list
 *   project row: segmentMetadataKey → that object
 *
 * Every write goes to a new object and then points the row at it, so a
 * reader never sees half a write. Rows written before this keep their inline
 * `segmentMetadata` until their next write moves it out.
 */
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { randomUUID } from "crypto";
import type { StoredSegmentMetadata } from "../types/segment-metadata";

const s3 = new S3Client({});

function bucket(): string {
  const b = process.env.BUCKET_NAME;
  if (!b) throw new Error("BUCKET_NAME is not set; segment metadata lives in S3");
  return b;
}

/** Attributes to add to a ProjectionExpression so either storage form is readable. */
export const SEGMENT_METADATA_ATTRS = "segmentMetadata, segmentMetadataKey";

/** The scene metadata of a project row, wherever it is stored. */
export async function readSegmentMetadata(item: Record<string, unknown> | undefined | null): Promise<StoredSegmentMetadata[]> {
  if (!item) return [];
  const key = item.segmentMetadataKey;
  if (typeof key === "string" && key) {
    try {
      const res = await s3.send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
      const parsed = JSON.parse(await res.Body!.transformToString());
      return Array.isArray(parsed) ? (parsed as StoredSegmentMetadata[]) : [];
    } catch (err) {
      console.error(`[SegmentMetadata] Could not read ${key}:`, err);
      return [];
    }
  }
  return Array.isArray(item.segmentMetadata) ? (item.segmentMetadata as StoredSegmentMetadata[]) : [];
}

/** Loads the metadata into `item.segmentMetadata` in place, for code that reads the row. */
export async function hydrateSegmentMetadata<T extends Record<string, unknown>>(item: T): Promise<T> {
  (item as Record<string, unknown>).segmentMetadata = await readSegmentMetadata(item);
  return item;
}

/**
 * Writes the list to a new S3 object and returns the pieces of a DynamoDB
 * update that point the row at it (and drop any inline copy). Merge them into
 * the caller's own update so the pointer moves in the same conditional write.
 */
export async function stageSegmentMetadata(
  projectId: string,
  list: StoredSegmentMetadata[],
): Promise<{ set: string; remove: string; values: Record<string, unknown> }> {
  const key = `project-data/${projectId}/segment-metadata-${Date.now()}-${randomUUID().slice(0, 8)}.json`;
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket(),
      Key: key,
      Body: JSON.stringify(list),
      ContentType: "application/json",
    }),
  );
  return {
    set: "segmentMetadataKey = :segMetaKey",
    remove: "segmentMetadata",
    values: { ":segMetaKey": key },
  };
}

/** SET … REMOVE … from parts. */
export function updateExpression(setParts: string[], removeParts: string[] = []): string {
  return `SET ${setParts.join(", ")}${removeParts.length ? ` REMOVE ${removeParts.join(", ")}` : ""}`;
}
