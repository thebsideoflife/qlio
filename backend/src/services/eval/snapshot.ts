/**
 * What the agent delivered, kept for good: agent events expire after 30 days,
 * so every finished run writes its final cut to evals/delivered/. These
 * snapshots are the eval set.
 */
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const s3 = new S3Client({});
export const DELIVERED_PREFIX = "evals/delivered/";

export interface DeliveredSnapshot {
  projectId: string;
  assetId: string;
  runId: string;
  finishedAt: string;
  promptVersion: string;
  storyMapVersion: string | null;
  usedStoryMap: boolean;
  usedShots: boolean;
  brief: unknown;
  /** Microseries: the runbook followed, the keep level, and its checks at delivery. */
  runbook?: { followed: Array<{ id: string; name: string; version: number }>; keepLevel: number; checks: string | null };
  segments: Array<{ start: number; end: number; title: string }>;
  summary: string;
  iterations: number;
  cost: unknown;
}

export async function saveDelivered(bucket: string, snap: DeliveredSnapshot): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: `${DELIVERED_PREFIX}${snap.projectId}/${snap.finishedAt.replace(/[:.]/g, "-")}-${snap.runId}.json`,
      Body: JSON.stringify(snap),
      ContentType: "application/json",
    }),
  );
}

/** Every snapshot key, oldest first per project. */
export async function listDeliveredKeys(bucket: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const res = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: DELIVERED_PREFIX, ContinuationToken: token }));
    for (const o of res.Contents ?? []) if (o.Key?.endsWith(".json")) keys.push(o.Key);
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return keys.sort();
}

export async function readJson<T>(bucket: string, key: string): Promise<T> {
  const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return JSON.parse(await res.Body!.transformToString()) as T;
}

export async function writeJson(bucket: string, key: string, body: unknown): Promise<void> {
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: JSON.stringify(body), ContentType: "application/json" }));
}
