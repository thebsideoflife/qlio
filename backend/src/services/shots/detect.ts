/**
 * Camera cuts: where the picture changes shot. A segment edge on a camera cut
 * is the cleanest edge there is, and knowing them means the agent doesn't
 * have to spend frame calls finding cuts we can measure.
 *
 * Detected with FFmpeg's scene score on the 360p reframe proxy, which keeps
 * every source frame at its source time, so a cut here is a cut in the master.
 */

/** Scene-change score (0–1) above which a frame starts a new shot. */
export const CUT_THRESHOLD = 0.3;
/** Shots shorter than this are flashes or flicker, not cuts. */
export const MIN_SHOT_SEC = 0.4;
export const SHOTS_VERSION = 2;

export interface ShotCuts {
  version: number;
  assetId: string;
  createdAt: string;
  fps: number;
  /** Time of the first frame of each new shot, ascending (seconds). */
  cuts: number[];
  /** Loudness of each second of the source audio (RMS, dBFS; silence is -90). */
  loudness?: number[];
}

/** FFmpeg arguments: the RMS level of each one-second block of the first audio track. */
export function loudnessArgs(input: string): string[] {
  return [
    "-hide_banner", "-nostdin", "-loglevel", "error",
    "-i", input,
    "-vn", "-sn", "-dn", "-map", "0:a:0",
    "-af",
    "aresample=8000,aformat=channel_layouts=mono,asetnsamples=n=8000:p=0," +
      "astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level," +
      "ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-",
    "-f", "null", "-",
  ];
}

/** Parse the per-second RMS print into an array indexed by second. */
export function parseLoudness(text: string): number[] {
  const out: number[] = [];
  let t: number | null = null;
  for (const line of text.split("\n")) {
    const time = /pts_time:([\d.]+)/.exec(line);
    if (time) {
      t = Number(time[1]);
      continue;
    }
    const level = /lavfi\.astats\.Overall\.RMS_level=(-?[\d.]+|-inf|inf|nan)/.exec(line);
    if (level && t !== null) {
      const v = Number(level[1]);
      out[Math.round(t)] = Number.isFinite(v) ? Math.max(-90, Math.round(v * 10) / 10) : -90;
      t = null;
    }
  }
  for (let i = 0; i < out.length; i++) if (out[i] === undefined) out[i] = -90;
  return out;
}

/** FFmpeg arguments: print the time and score of every frame over the threshold. */
export function sceneDetectArgs(input: string, threshold = CUT_THRESHOLD): string[] {
  return [
    "-hide_banner", "-nostdin", "-loglevel", "error",
    "-i", input,
    "-an", "-sn", "-dn",
    "-vf", `select='gt(scene,${threshold})',metadata=print:file=-`,
    "-f", "null", "-",
  ];
}

/**
 * Parse `metadata=print` output:
 *   frame:0    pts:12345   pts_time:5.147
 *   lavfi.scene_score=0.452
 */
export function parseSceneOutput(text: string): Array<{ t: number; score: number }> {
  const out: Array<{ t: number; score: number }> = [];
  let t: number | null = null;
  for (const line of text.split("\n")) {
    const time = /pts_time:([\d.]+)/.exec(line);
    if (time) {
      t = Number(time[1]);
      continue;
    }
    const score = /lavfi\.scene_score=([\d.]+)/.exec(line);
    if (score && t !== null) {
      out.push({ t, score: Number(score[1]) });
      t = null;
    }
  }
  return out;
}

/**
 * Cuts from raw detections: drop the first frame, keep the strongest of any
 * detections closer together than MIN_SHOT_SEC, snap to the frame grid.
 */
export function cleanCuts(raw: Array<{ t: number; score: number }>, fps: number, duration: number): number[] {
  const sorted = raw.filter((r) => r.t > 0.05 && (!duration || r.t < duration - 0.05)).sort((a, b) => a.t - b.t);
  const kept: Array<{ t: number; score: number }> = [];
  for (const r of sorted) {
    const prev = kept[kept.length - 1];
    if (prev && r.t - prev.t < MIN_SHOT_SEC) {
      if (r.score > prev.score) kept[kept.length - 1] = r;
      continue;
    }
    kept.push(r);
  }
  const frame = fps > 0 ? 1 / fps : 0;
  return kept.map((r) => (frame ? Math.round(r.t / frame) * frame : r.t)).map((t) => Math.round(t * 1000) / 1000);
}

/** The cut nearest to `t` within `within` seconds, or null. Binary search. */
export function nearestCut(cuts: number[], t: number, within: number): number | null {
  let lo = 0;
  let hi = cuts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cuts[mid] < t) lo = mid + 1;
    else hi = mid - 1;
  }
  let best: number | null = null;
  for (const i of [lo - 1, lo]) {
    const c = cuts[i];
    if (c !== undefined && Math.abs(c - t) <= within && (best === null || Math.abs(c - t) < Math.abs(best - t))) best = c;
  }
  return best;
}

/** The cut inside [from, to] closest to `prefer`, or null. */
export function cutInWindow(cuts: number[], from: number, to: number, prefer: number): number | null {
  if (to < from) return null;
  // First cut at or after `from`
  let lo = 0;
  let hi = cuts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cuts[mid] < from) lo = mid + 1;
    else hi = mid;
  }
  let best: number | null = null;
  for (let i = lo; i < cuts.length && cuts[i] <= to; i++) {
    if (best === null || Math.abs(cuts[i] - prefer) < Math.abs(best - prefer)) best = cuts[i];
  }
  return best;
}
