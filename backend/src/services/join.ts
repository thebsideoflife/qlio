/**
 * Joining titles: several uploaded masters stitched, in order, into one new
 * master. Pure planning only (probe parsing, compatibility, pieces); the
 * FFmpeg work lives in handlers/joinAssets.ts.
 *
 * Two paths:
 *  - copy: every source has the same video and audio format, so the files are
 *    concatenated without re-encoding (fast, lossless).
 *  - normalize: formats differ, so each source is re-encoded to one target in
 *    parallel 5-minute pieces (PIECE_SECONDS) (keeps each Lambda well under
 *    15 minutes), then the pieces are concatenated. Pieces carry PCM audio and
 *    the final pass encodes AAC once, so there are no clicks at the joins.
 */

export const MAX_JOIN_SOURCES = 12;
/** Keep the joined file inside a 10 GB Lambda /tmp with room to spare. */
export const MAX_JOIN_BYTES = 9 * 1024 ** 3;
/** ~5 min of 1080p at veryfast encodes in ~6–7 min on a 3 GB Lambda: half the 15-min cap. */
export const PIECE_SECONDS = 300;
/** A JOINING title that has not moved for this long is reported as failed. */
export const JOIN_STALE_MS = 90 * 60 * 1000;

export interface ProbedSource {
  duration: number;
  video: {
    codec: string;
    width: number;
    height: number;
    /** Rational, e.g. "30000/1001" */
    fps: string;
    pixFmt: string;
    profile: string;
  } | null;
  audio: { codec: string; sampleRate: number; channels: number } | null;
}

export interface JoinTarget {
  width: number;
  height: number;
  fps: string;
}

export interface JoinPiece {
  index: number;
  source: number;
  start: number;
  duration: number;
}

/** Parse `ffprobe -show_streams -show_format -of json` output. */
export function parseProbe(json: unknown): ProbedSource {
  const data = json as {
    streams?: Array<Record<string, unknown>>;
    format?: { duration?: string };
  };
  const streams = data.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video" && !(s.disposition as { attached_pic?: number } | undefined)?.attached_pic);
  const a = streams.find((s) => s.codec_type === "audio");
  const duration = Number(data.format?.duration ?? v?.duration ?? 0);
  return {
    duration: Number.isFinite(duration) ? duration : 0,
    video: v
      ? {
          codec: String(v.codec_name ?? ""),
          width: Number(v.width ?? 0),
          height: Number(v.height ?? 0),
          fps: String(v.r_frame_rate ?? v.avg_frame_rate ?? "30/1"),
          pixFmt: String(v.pix_fmt ?? ""),
          profile: String(v.profile ?? ""),
        }
      : null,
    audio: a
      ? {
          codec: String(a.codec_name ?? ""),
          sampleRate: Number(a.sample_rate ?? 0),
          channels: Number(a.channels ?? 0),
        }
      : null,
  };
}

export function fpsValue(fps: string): number {
  const [n, d] = fps.split("/").map(Number);
  const value = d ? n / d : n;
  return Number.isFinite(value) && value > 0 ? value : 30;
}

/** True when the sources can be concatenated without re-encoding. */
export function canStreamCopy(sources: ProbedSource[]): boolean {
  if (sources.length < 2) return false;
  const first = sources[0];
  if (!first.video) return false;
  return sources.every((s) => {
    if (!s.video) return false;
    const sameVideo =
      s.video.codec === first.video!.codec &&
      s.video.width === first.video!.width &&
      s.video.height === first.video!.height &&
      Math.abs(fpsValue(s.video.fps) - fpsValue(first.video!.fps)) < 0.001 &&
      s.video.pixFmt === first.video!.pixFmt &&
      s.video.profile === first.video!.profile;
    const sameAudio =
      (s.audio === null && first.audio === null) ||
      (s.audio !== null &&
        first.audio !== null &&
        s.audio.codec === first.audio.codec &&
        s.audio.sampleRate === first.audio.sampleRate &&
        s.audio.channels === first.audio.channels);
    return sameVideo && sameAudio;
  });
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Output format for the normalize path: the first source's frame size and
 * frame rate, with the short side capped at 1080 (exports never exceed it).
 */
export function joinTarget(sources: ProbedSource[]): JoinTarget {
  const v = sources.find((s) => s.video)?.video;
  if (!v || !v.width || !v.height) return { width: 1920, height: 1080, fps: "30/1" };
  const scale = Math.min(1, 1080 / Math.min(v.width, v.height));
  const fps = fpsValue(v.fps) > 120 ? "30/1" : v.fps;
  return { width: even(v.width * scale), height: even(v.height * scale), fps };
}

/** Pieces of at most `pieceSeconds`, in output order. */
export function planPieces(durations: number[], pieceSeconds = PIECE_SECONDS): JoinPiece[] {
  const pieces: JoinPiece[] = [];
  durations.forEach((total, source) => {
    for (let start = 0; start < total - 0.05; start += pieceSeconds) {
      pieces.push({ index: pieces.length, source, start, duration: Math.min(pieceSeconds, total - start) });
    }
  });
  return pieces;
}

/** Video filter that fits any source into the target frame. */
export function normalizeFilter(t: JoinTarget): string {
  return [
    `scale=${t.width}:${t.height}:force_original_aspect_ratio=decrease`,
    `pad=${t.width}:${t.height}:(ow-iw)/2:(oh-ih)/2`,
    "setsar=1",
    `fps=${t.fps}`,
    "format=yuv420p",
  ].join(",");
}

/** Lines for the FFmpeg concat demuxer; single quotes escaped. */
export function concatList(paths: string[]): string {
  return paths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n") + "\n";
}

/** Default name for a joined title: "A + B", or "A + 2 more". */
export function joinedTitle(titles: string[]): string {
  const clean = titles.map((t) => t.replace(/\.(mp4|mov|m4v|mkv|webm)$/i, "").trim()).filter(Boolean);
  if (clean.length === 0) return "Joined title";
  if (clean.length <= 2) return clean.join(" + ").slice(0, 200);
  return `${clean[0]} + ${clean.length - 1} more`.slice(0, 200);
}

/** Validate the requested order: 2–MAX unique ids. Returns an error or null. */
export function validateJoinIds(ids: unknown): string | null {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !id)) return "assetIds must be a list of title ids";
  if (ids.length < 2) return "Pick at least two titles to join";
  if (ids.length > MAX_JOIN_SOURCES) return `Join at most ${MAX_JOIN_SOURCES} titles at once`;
  if (new Set(ids).size !== ids.length) return "A title can only appear once";
  return null;
}

/* ---- FFmpeg arguments (shared by the Lambda and its tests) ------------- */

const CONCAT_INPUT = ["-f", "concat", "-safe", "0", "-protocol_whitelist", "file,http,https,tcp,tls,crypto"];

/** Same-format sources: concatenate without re-encoding. */
export function copyConcatArgs(listFile: string, out: string): string[] {
  return [...CONCAT_INPUT, "-i", listFile, "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", out];
}

/** One normalize piece: H.264 at the target size and rate, PCM stereo audio. */
export function pieceArgs(input: string, piece: JoinPiece, target: JoinTarget, hasAudio: boolean, out: string): string[] {
  return [
    "-ss", piece.start.toFixed(3), "-i", input,
    ...(hasAudio ? [] : ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]),
    "-t", piece.duration.toFixed(3),
    "-map", "0:v:0", "-map", hasAudio ? "0:a:0" : "1:a:0",
    "-vf", normalizeFilter(target),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
    "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2",
    out,
  ];
}

/** Normalized pieces: copy the video, encode the audio once. */
export function finishArgs(listFile: string, out: string): string[] {
  return [...CONCAT_INPUT, "-i", listFile, "-map", "0:v:0", "-map", "0:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", out];
}
