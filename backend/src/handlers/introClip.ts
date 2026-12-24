/**
 * The cut's intro clip.
 *
 *   POST   /projects/{projectId}/intro-clip/upload  { fileName, contentType } → { key, uploadUrl } (PUT the file there)
 *   PUT    /projects/{projectId}/intro-clip         { key, name, durationSec, placement } → { introClip }
 *   DELETE /projects/{projectId}/intro-clip         → removes it from the cut
 *
 * Parts already rendered without (or with another) clip show as out of date
 * on the Export page, through their render fingerprint.
 */
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "crypto";
import { checkAuth } from "../utils/auth";
import { INTRO_MAX_SECONDS, parseIntroClip } from "../utils/introClip";

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3 = new S3Client({});
const PROJECTS_TABLE = process.env.PROJECTS_TABLE!;
const BUCKET = process.env.BUCKET_NAME!;
const MAX_BYTES = 500 * 1024 * 1024;

const reply = (statusCode: number, body: unknown) => ({
  statusCode,
  headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  body: JSON.stringify(body),
});

const EXT: Record<string, string> = { "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm" };

export const handler = async (event: APIGatewayProxyEventV2) => {
  const denied = await checkAuth(event as never);
  if (denied) return denied;
  const method = event.requestContext?.http?.method ?? "GET";
  const projectId = event.pathParameters?.projectId;
  if (!projectId) return reply(404, { error: "Not found" });
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return reply(400, { error: "Invalid JSON" });
  }

  try {
    if (method === "POST" && (event.rawPath ?? "").endsWith("/intro-clip/upload")) {
      const contentType = String(body.contentType ?? "");
      const ext = EXT[contentType];
      if (!ext) return reply(400, { error: "Use an MP4, MOV or WebM video" });
      const key = `intro-clips/${projectId}/${randomUUID()}.${ext}`;
      const uploadUrl = await getSignedUrl(s3, new PutObjectCommand({ Bucket: BUCKET, Key: key, ContentType: contentType }), { expiresIn: 900 });
      return reply(200, { key, uploadUrl, maxSeconds: INTRO_MAX_SECONDS });
    }

    if (method === "PUT") {
      const clip = parseIntroClip({ ...body, setAt: new Date().toISOString() }, projectId);
      if (!clip) return reply(400, { error: `The clip must be uploaded for this cut and run ${INTRO_MAX_SECONDS} seconds or less` });
      try {
        const head = await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: clip.key }));
        if ((head.ContentLength ?? 0) > MAX_BYTES) return reply(400, { error: "That file is over 500 MB" });
      } catch {
        return reply(400, { error: "The clip hasn't finished uploading" });
      }
      await doc.send(
        new UpdateCommand({
          TableName: PROJECTS_TABLE,
          Key: { projectId },
          UpdateExpression: "SET introClip = :c, updatedAt = :u",
          ConditionExpression: "attribute_exists(projectId)",
          ExpressionAttributeValues: { ":c": clip, ":u": new Date().toISOString() },
        }),
      );
      return reply(200, { introClip: clip });
    }

    if (method === "DELETE") {
      await doc.send(
        new UpdateCommand({
          TableName: PROJECTS_TABLE,
          Key: { projectId },
          UpdateExpression: "REMOVE introClip SET updatedAt = :u",
          ConditionExpression: "attribute_exists(projectId)",
          ExpressionAttributeValues: { ":u": new Date().toISOString() },
        }),
      );
      return reply(200, { introClip: null });
    }
    return reply(404, { error: "Not found" });
  } catch (err) {
    if ((err as { name?: string }).name === "ConditionalCheckFailedException") return reply(404, { error: "Project not found" });
    console.error("[introClip] failed:", err);
    return reply(500, { error: (err as Error).message });
  }
};
