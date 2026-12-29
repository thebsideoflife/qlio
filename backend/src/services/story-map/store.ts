/**
 * Story Maps live in the media bucket (storymaps/{assetId}.json); the asset
 * row carries the status so the app can show progress without reading S3.
 */
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { StoryMap } from "./types";

const s3 = new S3Client({});

export const storyMapKey = (assetId: string) => `storymaps/${assetId}.json`;

export type StoryMapStatus = "building" | "ready" | "failed";

export async function saveStoryMap(bucket: string, map: StoryMap): Promise<void> {
  // The pre-name-fix copy belongs to the old map; the next name check starts from this one
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: `storymaps/${map.assetId}.original.json` })).catch(() => undefined);
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: storyMapKey(map.assetId),
      Body: JSON.stringify(map),
      ContentType: "application/json",
    }),
  );
}

/** The stored map, or null when there is none. */
export async function loadStoryMap(bucket: string, assetId: string): Promise<StoryMap | null> {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: storyMapKey(assetId) }));
    return JSON.parse(await res.Body!.transformToString()) as StoryMap;
  } catch (err) {
    const name = (err as { name?: string }).name;
    if (name === "NoSuchKey" || name === "AccessDenied" || name === "NotFound") return null;
    throw err;
  }
}
