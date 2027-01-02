/**
 * Every crop change lands on the camera cut's first frame.
 *
 * The reframe service reports each shot's start in seconds; rounded onto the
 * frame grid it can come out a frame early or late, and the crop then changes
 * one frame off the cut: one frame of the new shot in the old crop (or the old
 * shot in the new one). Watched, that reads as a stutter at every cut.
 *
 * For each hold after the first, this decodes a few frames either side from
 * the frame-exact proxy (tiny and grey), finds the one where the picture
 * actually changes, and moves the hold there. Holds that aren't on a clear
 * cut (a zoom change mid-shot) are left where they are.
 */
import { spawn } from "child_process";

export const SNAP_RADIUS = 3; // frames either side
const W = 64;
const H = 36;

/** Mean absolute difference between two grey frames. */
export function frameDiff(a: Uint8Array, b: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

/**
 * Given differences between consecutive frames (diffs[k] = frame k vs k+1),
 * the index of the first frame of the new shot, or null when no step is
 * clearly a cut: the biggest change must be well above the rest.
 */
export function cutIndex(diffs: number[]): number | null {
  if (diffs.length < 2) return null;
  let best = 0;
  for (let k = 1; k < diffs.length; k++) if (diffs[k] > diffs[best]) best = k;
  const others = diffs.filter((_, k) => k !== best).sort((x, y) => x - y);
  const typical = others[Math.floor(others.length / 2)] ?? 0;
  if (diffs[best] < 8 || diffs[best] < typical * 3 + 2) return null;
  return best + 1;
}

/** Decode `count` grey 64×36 frames starting at frame `first` of the proxy. */
function readFrames(ffmpeg: string, url: string, fps: number, first: number, count: number): Promise<Uint8Array[]> {
  return new Promise((resolve, reject) => {
    const ss = Math.max(0, (first - 0.5) / fps);
    const p = spawn(ffmpeg, [
      "-v", "error",
      "-ss", ss.toFixed(4),
      "-i", url,
      "-frames:v", String(count),
      "-vf", `scale=${W}:${H},format=gray`,
      "-f", "rawvideo",
      "pipe:1",
    ]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (c: Buffer) => chunks.push(c));
    p.on("error", reject);
    const timer = setTimeout(() => p.kill("SIGKILL"), 30_000);
    p.on("close", () => {
      clearTimeout(timer);
      const all = Buffer.concat(chunks);
      const size = W * H;
      const frames: Uint8Array[] = [];
      for (let o = 0; o + size <= all.length; o += size) frames.push(new Uint8Array(all.subarray(o, o + size)));
      resolve(frames);
    });
  });
}

export interface SnapKeyframe {
  time: number; // seconds from the segment start
}

/**
 * Move holds onto their cut frames, in place. `segments[i].startTime` is the
 * segment's source start; keyframes.get(i) its holds. Returns how many moved.
 */
export async function snapHoldsToCuts(p: {
  ffmpeg: string;
  proxyUrl: string;
  fps: number;
  segments: Array<{ startTime: number; endTime: number }>;
  keyframes: Map<number, SnapKeyframe[]>;
  deadlineAt: number;
  parallel?: number;
}): Promise<{ moved: number; checked: number }> {
  const jobs: Array<{ seg: { startTime: number; endTime: number }; kf: SnapKeyframe }> = [];
  p.keyframes.forEach((kfs, i) => {
    const seg = p.segments[i];
    if (!seg) return;
    for (const kf of kfs) if (kf.time > 0.05) jobs.push({ seg, kf });
  });
  let moved = 0;
  let checked = 0;
  let next = 0;
  const worker = async () => {
    while (next < jobs.length && Date.now() < p.deadlineAt) {
      const { seg, kf } = jobs[next++];
      const at = Math.round((seg.startTime + kf.time) * p.fps);
      const first = at - SNAP_RADIUS;
      try {
        const frames = await readFrames(p.ffmpeg, p.proxyUrl, p.fps, first, 2 * SNAP_RADIUS + 1);
        checked++;
        if (frames.length < 2 * SNAP_RADIUS + 1) continue;
        const diffs = frames.slice(0, -1).map((f, k) => frameDiff(f, frames[k + 1]));
        const k = cutIndex(diffs);
        if (k == null) continue;
        const cutFrame = first + k;
        if (cutFrame === at) continue;
        // On the clip's own frame grid (frame 0 = the segment's first frame)
        const t = (cutFrame - Math.round(seg.startTime * p.fps)) / p.fps;
        // Stay inside the segment and after the segment open
        if (t <= 0.02 || seg.startTime + t >= seg.endTime - 0.02) continue;
        kf.time = Math.round(t * 1e6) / 1e6;
        moved++;
      } catch {
        /* leave this hold as it is */
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(p.parallel ?? 6, jobs.length) }, worker));
  // Keep each segment's holds in order after moving
  p.keyframes.forEach((kfs) => kfs.sort((a, b) => a.time - b.time));
  return { moved, checked };
}
