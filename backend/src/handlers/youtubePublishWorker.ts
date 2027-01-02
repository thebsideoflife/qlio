/**
 * Publishes a project's scenes to a connected YouTube channel, one scene at a
 * time, in story order. Invoked asynchronously by the YouTube API handler.
 *
 * - Each scene: resumable upload from the rendered file in S3, then its
 *   thumbnail and its place in the series playlist. A thumbnail or playlist
 *   refusal never fails the scene.
 * - Progress is saved after every step, so a stop at any point loses nothing.
 * - Lambda's 15-minute limit: past ~12 minutes it hands off to a fresh
 *   invocation of itself (heartbeat + continuation, as the IQ worker does).
 * - YouTube's daily limit: the job pauses as "waiting_quota" and is resumed
 *   from the Export page once the quota resets (midnight Pacific).
 * - No caption tracks are uploaded.
 * - The person's Google sign-in arrives in the invocation (never stored) and
 *   lasts about an hour. If it runs out mid-series the job waits as
 *   "needs_signin"; signing in again from the Export page finishes it. The
 *   sign-in is revoked when the job stops for good.
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { revoke } from "../services/youtube/oauth";
import { addToPlaylist, createPlaylist, setThumbnail, uploadFromS3, YouTubeApiError } from "../services/youtube/api";
import { readDetail, tally, updateSummary, videoUrl, writeDetail, type PublishJobDetail, type PublishJobSummary } from "../services/youtube/job";
import { publishAtFor, videoResource } from "../services/youtube/metadata";
import { readSegmentMetadata } from "../services/segmentMetadataStore";

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const lambda = new LambdaClient({});
const PROJECTS_TABLE = process.env.PROJECTS_TABLE!;
const BUCKET_NAME = process.env.BUCKET_NAME!;
const HANDOFF_MS = 12 * 60 * 1000;
const MAX_SCENE_ATTEMPTS = 3;

/** Don't start a part with less sign-in left than this. */
const TOKEN_MARGIN_MS = 4 * 60 * 1000;

interface WorkerEvent {
  projectId: string;
  jobId: string;
  token: string;
  tokenExpiresAt: number;
  hop?: number;
}

export const handler = async (event: WorkerEvent) => {
  const started = Date.now();
  const { projectId, jobId, token, tokenExpiresAt } = event;
  const hop = event.hop ?? 0;
  if (!token) return { skipped: "no sign-in" };

  const project = (await doc.send(new GetCommand({ TableName: PROJECTS_TABLE, Key: { projectId }, ConsistentRead: true }))).Item;
  const summary = project?.youtubePublishJob as PublishJobSummary | undefined;
  if (!project || !summary || summary.jobId !== jobId || (summary.status !== "queued" && summary.status !== "uploading")) {
    await revoke(token);
    return { skipped: "not the current job" };
  }

  const detail = await readDetail(BUCKET_NAME, summary.detailKey);
  if (!detail) {
    await updateSummary(doc, PROJECTS_TABLE, projectId, jobId, { status: "failed", message: "The publish job's details are missing; start it again." });
    await revoke(token);
    return { failed: "no detail" };
  }
  const save = async (patch: Partial<PublishJobSummary> = {}) => {
    await writeDetail(BUCKET_NAME, summary.detailKey, detail);
    return updateSummary(doc, PROJECTS_TABLE, projectId, jobId, { ...tally(detail), heartbeatAt: new Date().toISOString(), ...patch });
  };

  if (!(await save({ status: "uploading", message: null }))) {
    await revoke(token);
    return { skipped: "superseded" };
  }
  const needsSignIn = async () => {
    for (const sc of detail.scenes) if (sc.status === "uploading") sc.status = "pending";
    await save({ status: "needs_signin", message: "The Google sign-in ran out before every part was up. Sign in again to finish; uploaded parts stay up." });
    await revoke(token);
    return { paused: "sign-in expired" };
  };

  const metadata = await readSegmentMetadata(project);
  const metaFor = (id: string) => metadata.find((m) => m.segmentId === id);

  try {
    // The series playlist, once
    if (detail.options.playlist.mode === "create" && !detail.playlistId) {
      const privacy = detail.options.schedule.mode === "scheduled" ? "public" : detail.options.privacy;
      detail.playlistId = await createPlaylist(token, detail.options.playlist.title, `${detail.series}: the full series, in order.`, privacy);
      await save({ playlistUrl: `https://www.youtube.com/playlist?list=${detail.playlistId}` });
    }

    for (const [index, scene] of detail.scenes.entries()) {
      if (scene.status === "uploaded") continue;
      if (Date.now() - started > HANDOFF_MS) {
        await save();
        await lambda.send(
          new InvokeCommand({
            FunctionName: process.env.AWS_LAMBDA_FUNCTION_NAME!,
            InvocationType: "Event",
            Payload: Buffer.from(JSON.stringify({ projectId, jobId, token, tokenExpiresAt, hop: hop + 1 } satisfies WorkerEvent)),
          }),
        );
        return { handedOff: true, at: index };
      }
      if (Date.now() > tokenExpiresAt - TOKEN_MARGIN_MS) return needsSignIn();
      // A cancel from the Export page stops before the next scene
      const now = (await doc.send(new GetCommand({ TableName: PROJECTS_TABLE, Key: { projectId }, ProjectionExpression: "youtubePublishJob", ConsistentRead: true }))).Item?.youtubePublishJob as PublishJobSummary | undefined;
      if (!now || now.jobId !== jobId || now.status === "cancelled") {
        await writeDetail(BUCKET_NAME, summary.detailKey, detail);
        await revoke(token);
        return { cancelled: true };
      }

      scene.status = "uploading";
      scene.attempts = (scene.attempts ?? 0) + 1;
      scene.publishAt = publishAtFor(detail.options, index);
      await save({ message: `Uploading part ${scene.part} of ${detail.scenes.length}` });

      try {
        const video = videoResource({
          sceneTitle: scene.title,
          series: detail.series,
          part: scene.part,
          total: detail.scenes.length,
          meta: metaFor(scene.segmentId),
          options: detail.options,
          publishAt: scene.publishAt,
          isShort: scene.isShort,
          language: detail.language,
        });
        if (scene.video) video.snippet = { ...video.snippet, ...scene.video };
        let result: { videoId: string };
        try {
          result = await uploadFromS3({
            token,
            bucket: scene.render.bucket,
            key: scene.render.key,
            video,
            sessionUrl: scene.sessionUrl,
            onSession: async (url) => {
              scene.sessionUrl = url;
              await writeDetail(BUCKET_NAME, summary.detailKey, detail);
            },
          });
        } catch (err) {
          // An expired session starts over once with a new one
          if (err instanceof YouTubeApiError && err.reason === "sessionExpired") {
            scene.sessionUrl = null;
            result = await uploadFromS3({ token, bucket: scene.render.bucket, key: scene.render.key, video, onSession: async (url) => { scene.sessionUrl = url; await writeDetail(BUCKET_NAME, summary.detailKey, detail); } });
          } else throw err;
        }
        scene.videoId = result.videoId;
        scene.url = videoUrl(result.videoId, scene.isShort);
        scene.sessionUrl = null;
        scene.status = "uploaded";
        scene.error = undefined;
        await save();

        if (scene.thumbnailKey) {
          try {
            await setThumbnail(token, result.videoId, BUCKET_NAME, scene.thumbnailKey);
            scene.thumbnail = "set";
          } catch (err) {
            if (err instanceof YouTubeApiError && err.isQuota) throw err;
            scene.thumbnail = err instanceof YouTubeApiError && err.status === 403 ? "skipped" : "failed";
            scene.thumbnailNote = err instanceof YouTubeApiError && err.status === 403 ? "YouTube allows custom thumbnails only on verified channels (and not on every Short)." : (err as Error).message.slice(0, 200);
          }
        }
        if (detail.playlistId) {
          try {
            await addToPlaylist(token, detail.playlistId, result.videoId, index);
            scene.playlist = "added";
          } catch (err) {
            if (err instanceof YouTubeApiError && err.isQuota) throw err;
            scene.playlist = "failed";
          }
        }
        await save();
      } catch (err) {
        if (err instanceof YouTubeApiError && (err.isQuota || err.isAuth)) throw err;
        // The rest of the series still goes out; Resume retries this scene (never loop here)
        scene.status = "failed";
        scene.error = `${(err as Error).message.slice(0, 280)}${(scene.attempts ?? 0) >= MAX_SCENE_ATTEMPTS ? " (failed several times; check the rendered file)" : ""}`;
        await save();
      }
    }

    const t = tally(detail);
    await revoke(token);
    await save({
      status: t.failed > 0 ? "completed_with_errors" : "completed",
      message: t.failed > 0 ? `${t.failed} scene${t.failed === 1 ? "" : "s"} didn't upload. Resume to retry them.` : null,
    });
    return { done: true, ...t };
  } catch (err) {
    for (const s of detail.scenes) if (s.status === "uploading") s.status = "pending";
    if (err instanceof YouTubeApiError && err.isAuth) return needsSignIn();
    await revoke(token);
    if (err instanceof YouTubeApiError && err.isQuota) {
      await save({ status: "waiting_quota", message: "YouTube's daily upload limit is reached. Sign in again after it resets at midnight Pacific to finish; uploaded parts stay up." });
      return { paused: "quota" };
    }
    console.error("[youtube] publish failed:", err);
    await save({ status: "failed", message: (err as Error).message.slice(0, 300) });
    return { failed: true };
  }
};

/** For tests: which scenes a resume would retry. */
export function retryable(detail: PublishJobDetail): string[] {
  return detail.scenes.filter((s) => s.status !== "uploaded").map((s) => s.segmentId);
}
