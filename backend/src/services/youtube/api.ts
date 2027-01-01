/**
 * The few YouTube Data API v3 calls publishing needs.
 *
 * Uploads are resumable and stream straight from S3 (no temp file): open a
 * session, PUT the bytes, and if the connection drops, ask YouTube how much
 * it has and send the rest from that offset. Re-using the session matters:
 * every new session is another videos.insert against the daily quota.
 *
 * No caption tracks: captions, when wanted, are burned in at render time.
 */
import { GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Readable } from "stream";

const s3 = new S3Client({});
const API = "https://www.googleapis.com/youtube/v3";
const UPLOAD = "https://www.googleapis.com/upload/youtube/v3";

/** A YouTube refusal, classified so the worker knows whether to stop for the day. */
export class YouTubeApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason: string | null,
  ) {
    super(message);
  }
  /** Out of daily quota or upload allowance: wait for tomorrow (quota resets at midnight Pacific). */
  get isQuota(): boolean {
    return this.reason === "quotaExceeded" || this.reason === "uploadLimitExceeded" || this.reason === "dailyLimitExceeded" || this.reason === "rateLimitExceeded";
  }
  /** The channel's token was revoked or expired for good. */
  get isAuth(): boolean {
    return this.status === 401 || this.reason === "authError" || this.reason === "invalid_grant";
  }
}

async function apiError(res: Response, what: string): Promise<YouTubeApiError> {
  let reason: string | null = null;
  let message = `${what} failed (${res.status})`;
  try {
    const body = (await res.json()) as { error?: { message?: string; errors?: Array<{ reason?: string }> } };
    reason = body.error?.errors?.[0]?.reason ?? null;
    if (body.error?.message) message = `${what}: ${body.error.message}`;
  } catch {
    // not JSON
  }
  return new YouTubeApiError(message, res.status, reason);
}

export interface MyChannel {
  channelId: string;
  title: string;
  thumbnailUrl: string | null;
}

export async function getMyChannel(token: string): Promise<MyChannel> {
  const res = await fetch(`${API}/channels?part=snippet&mine=true`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw await apiError(res, "Reading the channel");
  const data = (await res.json()) as { items?: Array<{ id: string; snippet?: { title?: string; thumbnails?: { default?: { url?: string } } } }> };
  const ch = data.items?.[0];
  if (!ch) throw new YouTubeApiError("This Google account has no YouTube channel. Create one in YouTube first.", 404, "noChannel");
  return { channelId: ch.id, title: ch.snippet?.title ?? "YouTube channel", thumbnailUrl: ch.snippet?.thumbnails?.default?.url ?? null };
}

export interface VideoResource {
  snippet: { title: string; description: string; tags: string[]; categoryId: string; defaultLanguage?: string; defaultAudioLanguage?: string };
  status: {
    privacyStatus: "public" | "unlisted" | "private";
    publishAt?: string;
    selfDeclaredMadeForKids: boolean;
    embeddable: boolean;
    /** YouTube's altered-or-synthetic disclosure: cut from real footage, nothing generated. */
    containsSyntheticMedia?: boolean;
  };
}

/**
 * Uploads one video from S3. `onSession` is called with the resumable session
 * URL as soon as it exists, so a worker that stops mid-upload can resume the
 * same session later instead of starting (and paying for) a new one.
 */
export async function uploadFromS3(opts: {
  token: string;
  bucket: string;
  key: string;
  video: VideoResource;
  sessionUrl?: string | null;
  onSession?: (url: string) => Promise<void>;
}): Promise<{ videoId: string }> {
  const head = await s3.send(new HeadObjectCommand({ Bucket: opts.bucket, Key: opts.key }));
  const size = Number(head.ContentLength ?? 0);
  if (!size) throw new Error(`The rendered video is empty or missing (${opts.key})`);
  const type = head.ContentType && head.ContentType.startsWith("video/") ? head.ContentType : "video/mp4";

  let session = opts.sessionUrl ?? null;
  if (!session) {
    const init = await fetch(`${UPLOAD}/videos?uploadType=resumable&part=snippet,status&notifySubscribers=false`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(size),
        "X-Upload-Content-Type": type,
      },
      body: JSON.stringify(opts.video),
      signal: AbortSignal.timeout(30_000),
    });
    if (!init.ok) throw await apiError(init, "Starting the upload");
    session = init.headers.get("location");
    if (!session) throw new Error("YouTube didn't return an upload session");
    await opts.onSession?.(session);
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    const offset = attempt === 0 && !opts.sessionUrl ? 0 : await uploadedBytes(session, size, opts.token);
    if (offset === "done") {
      // Already finished in an earlier attempt: ask once more to get the id
      const fin = await fetch(session, { method: "PUT", headers: { Authorization: `Bearer ${opts.token}`, "Content-Range": `bytes */${size}` } });
      if (fin.ok) return { videoId: ((await fin.json()) as { id: string }).id };
      throw await apiError(fin, "Finishing the upload");
    }
    try {
      const obj = await s3.send(new GetObjectCommand({ Bucket: opts.bucket, Key: opts.key, ...(offset > 0 ? { Range: `bytes=${offset}-` } : {}) }));
      const body = obj.Body as Readable;
      const res = await fetch(session, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${opts.token}`,
          "Content-Length": String(size - offset),
          "Content-Type": type,
          ...(offset > 0 ? { "Content-Range": `bytes ${offset}-${size - 1}/${size}` } : {}),
        },
        body: body as unknown as RequestInit["body"],
        // Node streams a request body only in half-duplex mode
        duplex: "half",
      } as RequestInit & { duplex: "half" });
      if (res.ok) return { videoId: ((await res.json()) as { id: string }).id };
      if (res.status === 308 || res.status >= 500) continue; // incomplete or YouTube hiccup: resume
      throw await apiError(res, "Uploading");
    } catch (err) {
      if (err instanceof YouTubeApiError) throw err;
      console.warn(`[youtube] upload attempt ${attempt + 1} interrupted:`, err);
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
  throw new Error("The upload kept getting interrupted; it can be resumed.");
}

/** How many bytes the session holds, or "done" when YouTube already has the whole file. */
async function uploadedBytes(session: string, size: number, token: string): Promise<number | "done"> {
  const res = await fetch(session, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Range": `bytes */${size}` } });
  if (res.ok) return "done";
  if (res.status === 308) {
    const range = res.headers.get("range"); // "bytes=0-12345"
    const m = range?.match(/bytes=0-(\d+)/);
    return m ? Number(m[1]) + 1 : 0;
  }
  if (res.status === 404 || res.status === 410) throw new YouTubeApiError("The upload session expired; the scene will start over.", res.status, "sessionExpired");
  throw await apiError(res, "Checking the upload");
}

/**
 * Sets a custom thumbnail. YouTube only allows this on channels that are
 * verified for custom thumbnails, and not for every Short; a refusal here
 * never fails the scene.
 */
export async function setThumbnail(token: string, videoId: string, bucket: string, key: string): Promise<void> {
  const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const bytes = Buffer.from(await obj.Body!.transformToByteArray());
  if (bytes.length > 2 * 1024 * 1024) throw new YouTubeApiError("The thumbnail is over YouTube's 2 MB limit.", 400, "tooLarge");
  const res = await fetch(`${UPLOAD}/thumbnails/set?videoId=${encodeURIComponent(videoId)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": obj.ContentType || "image/jpeg" },
    body: bytes,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw await apiError(res, "Setting the thumbnail");
}

export async function createPlaylist(token: string, title: string, description: string, privacyStatus: VideoResource["status"]["privacyStatus"]): Promise<string> {
  const res = await fetch(`${API}/playlists?part=snippet,status`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ snippet: { title: title.slice(0, 150), description: description.slice(0, 5000) }, status: { privacyStatus } }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw await apiError(res, "Creating the playlist");
  return ((await res.json()) as { id: string }).id;
}

export async function addToPlaylist(token: string, playlistId: string, videoId: string, position: number): Promise<void> {
  const res = await fetch(`${API}/playlistItems?part=snippet`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ snippet: { playlistId, position, resourceId: { kind: "youtube#video", videoId } } }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw await apiError(res, "Adding to the playlist");
}
