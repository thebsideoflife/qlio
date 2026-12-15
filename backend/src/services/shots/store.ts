import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { ShotCuts } from "./detect";

const s3 = new S3Client({});
export const shotsKey = (assetId: string) => `shots/${assetId}.json`;

export async function saveShots(bucket: string, shots: ShotCuts): Promise<void> {
  await s3.send(
    new PutObjectCommand({ Bucket: bucket, Key: shotsKey(shots.assetId), Body: JSON.stringify(shots), ContentType: "application/json" }),
  );
}

export async function loadShots(bucket: string, assetId: string): Promise<ShotCuts | null> {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: shotsKey(assetId) }));
    return JSON.parse(await res.Body!.transformToString()) as ShotCuts;
  } catch (err) {
    const name = (err as { name?: string }).name;
    if (name === "NoSuchKey" || name === "AccessDenied" || name === "NotFound") return null;
    throw err;
  }
}
