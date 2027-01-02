/**
 * A publish job: a small summary on the project row (status, counts) and the
 * per-scene detail in S3, so a long series never grows the row.
 *
 *   project.youtubePublishJob                      PublishJobSummary
 *   project-data/{projectId}/youtube-{jobId}.json  PublishJobDetail
 */
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { PublishOptions } from "./metadata";

const s3 = new S3Client({});

export type JobStatus = "queued" | "uploading" | "waiting_quota" | "needs_signin" | "completed" | "completed_with_errors" | "failed" | "cancelled";
export type SceneStatus = "pending" | "uploading" | "uploaded" | "failed";

export interface PublishScene {
  segmentId: string;
  part: number;
  /** Title, description, tags and category by the series rules, fixed when the upload was set up. */
  video?: { title: string; description: string; tags: string[]; categoryId: string };
  title: string;
  duration: number;
  isShort: boolean;
  render: { bucket: string; key: string };
  thumbnailKey: string | null;
  status: SceneStatus;
  /** Resumable session, kept so an interrupted upload resumes instead of starting over. */
  sessionUrl?: string | null;
  videoId?: string;
  url?: string;
  publishAt?: string | null;
  thumbnail?: "set" | "skipped" | "failed";
  thumbnailNote?: string;
  playlist?: "added" | "failed";
  error?: string;
  attempts?: number;
}

export interface PublishJobDetail {
  jobId: string;
  projectId: string;
  channelId: string;
  options: PublishOptions;
  series: string;
  /** BCP-47 language of the titles, descriptions and audio ("en"). */
  language?: string;
  playlistId?: string | null;
  scenes: PublishScene[];
}

export interface PublishJobSummary {
  jobId: string;
  status: JobStatus;
  channelId: string;
  channelTitle: string;
  total: number;
  uploaded: number;
  failed: number;
  createdAt: string;
  updatedAt: string;
  heartbeatAt: string;
  playlistUrl?: string | null;
  message?: string | null;
  detailKey: string;
}

export function detailKey(projectId: string, jobId: string): string {
  return `project-data/${projectId}/youtube-${jobId}.json`;
}

export async function readDetail(bucket: string, key: string): Promise<PublishJobDetail | null> {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return JSON.parse(await res.Body!.transformToString()) as PublishJobDetail;
  } catch {
    return null;
  }
}

export async function writeDetail(bucket: string, key: string, detail: PublishJobDetail): Promise<void> {
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: JSON.stringify(detail), ContentType: "application/json" }));
}

/** Updates fields of the summary, only while it's still this job (a newer job wins). */
export async function updateSummary(
  doc: DynamoDBDocumentClient,
  table: string,
  projectId: string,
  jobId: string,
  patch: Partial<PublishJobSummary>,
): Promise<boolean> {
  const fields = { ...patch, updatedAt: new Date().toISOString() };
  const names: Record<string, string> = { "#j": "youtubePublishJob" };
  const values: Record<string, unknown> = { ":id": jobId };
  const sets = Object.entries(fields).map(([k, v], i) => {
    names[`#f${i}`] = k;
    values[`:v${i}`] = v ?? null;
    return `#j.#f${i} = :v${i}`;
  });
  try {
    await doc.send(
      new UpdateCommand({
        TableName: table,
        Key: { projectId },
        UpdateExpression: `SET ${sets.join(", ")}`,
        ConditionExpression: "#j.jobId = :id",
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
      }),
    );
    return true;
  } catch (err) {
    if ((err as { name?: string }).name === "ConditionalCheckFailedException") return false;
    throw err;
  }
}

/** Counts for the summary from the detail. */
export function tally(detail: PublishJobDetail): { uploaded: number; failed: number; total: number } {
  return {
    total: detail.scenes.length,
    uploaded: detail.scenes.filter((s) => s.status === "uploaded").length,
    failed: detail.scenes.filter((s) => s.status === "failed").length,
  };
}

/** The address of a published video: Shorts get the Shorts player. */
export function videoUrl(videoId: string, isShort: boolean): string {
  return isShort ? `https://www.youtube.com/shorts/${videoId}` : `https://youtu.be/${videoId}`;
}

/** A worker that hasn't checked in for this long has died; the job can be resumed. */
export const STALE_MS = 20 * 60 * 1000;
