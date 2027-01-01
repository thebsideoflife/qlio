/**
 * Script-aware framing (test): a second look at each shot's 9:16 crop.
 *
 * Today's framing holds one crop per camera shot, placed by a detector that
 * doesn't know who is talking. Here a vision model sees two frames of each
 * shot with today's crop drawn on them, plus the lines spoken during the shot
 * and the cast, and says whom to hold on: the speaker, switching (as a cut)
 * when the speaker changes and the two can't share the crop.
 *
 * Code owns every number: holds start only inside the shot, at least 1.2 s
 * apart; positions are clamped so the crop stays in the picture; shots that
 * aren't plain full crops (zoomed out) are left alone. The result is saved as
 * a trial beside the current framing; nothing changes until a producer picks it.
 */
import { execFile } from "child_process";
import { promisify } from "util";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { randomUUID } from "crypto";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { pipeline } from "stream/promises";
import type { Readable } from "stream";
import { SPORELABS_SONNET_MODEL, sporelabsChatCompletions, type SporeLabsContentPart } from "../sporelabs";

const execFileAsync = promisify(execFile);
const FFMPEG = process.env.FFMPEG_PATH || "/opt/bin/ffmpeg";
const s3 = new S3Client({});

export const DIRECTOR_VERSION = 1;
/** A 9:16 crop of a 16:9 picture shows this share of its width. */
const CROP_W = (9 / 16) / (16 / 9);
const SHOTS_PER_CALL = 8;
const MIN_HOLD_SEC = 1.2;

export interface Keyframe {
  id: string;
  time: number;
  focusX: number;
  focusY: number;
  zoom: number;
  aiReasoning?: string;
  isAiGenerated: boolean;
}

export interface DirectorSegment {
  id: string;
  startTime: number;
  endTime: number;
  keyframes: Keyframe[];
}

export interface Shot {
  n: number;
  segmentId: string;
  start: number; // source seconds
  end: number;
  hold: Keyframe; // today's crop
  frames: number[]; // source seconds
  lines: Array<{ start: number; text: string }>;
}

export interface ShotDecision {
  n: number;
  keep: boolean;
  holds: Array<{ from: number; x: number; who: string }>;
  why: string;
}

export interface TrialShot {
  n: number;
  segmentId: string;
  start: number;
  end: number;
  changed: boolean;
  why: string;
  who: string[];
  /** Before/after still (today's crop red, the new one green), when changed. */
  stillKey?: string;
}

/** Crop window centre (0–1 of the width) for a cover crop placed at focusX. */
export const centreOf = (focusX: number) => focusX * (1 - CROP_W) + CROP_W / 2;
/** focusX that centres the crop on x (0–1 of the width), kept inside the picture. */
export const focusFor = (x: number) => Math.min(1, Math.max(0, (x - CROP_W / 2) / (1 - CROP_W)));

/** Camera shots as today's framing holds them: one per keyframe, inside the part. */
export function shotsOf(segments: DirectorSegment[], sentences: Array<{ start: number; end: number; text: string }>): Shot[] {
  const shots: Shot[] = [];
  for (const seg of [...segments].sort((a, b) => a.startTime - b.startTime)) {
    const kfs = [...seg.keyframes].sort((a, b) => a.time - b.time);
    kfs.forEach((kf, i) => {
      const start = seg.startTime + kf.time;
      const end = i + 1 < kfs.length ? seg.startTime + kfs[i + 1].time : seg.endTime;
      const dur = end - start;
      if (dur < 1) return;
      const frames = dur < 3 ? [start + dur / 2] : [start + dur * 0.25, start + dur * 0.75];
      const lines = sentences
        .filter((s) => s.end > start + 0.2 && s.start < end - 0.2)
        .map((s) => ({ start: Math.max(start, s.start), text: s.text }));
      shots.push({ n: shots.length + 1, segmentId: seg.id, start, end, hold: kf, frames, lines });
    });
  }
  return shots;
}

/** Keep only what code can stand behind; return holds as keyframes (segment time). */
export function holdsFor(shot: Shot, decision: ShotDecision | undefined, segStart: number): Keyframe[] | null {
  if (!decision || decision.keep || !decision.holds?.length) return null;
  if (!(shot.hold.zoom >= 0.99)) return null; // zoomed-out shots stay as they are
  const holds = decision.holds
    .filter((h) => Number.isFinite(h.from) && Number.isFinite(h.x) && h.x >= 0 && h.x <= 1)
    .map((h) => ({ ...h, from: Math.min(Math.max(h.from, shot.start), shot.end - MIN_HOLD_SEC) }))
    .sort((a, b) => a.from - b.from);
  if (!holds.length) return null;
  holds[0].from = shot.start; // the first hold opens the shot
  const kept: typeof holds = [];
  for (const h of holds) {
    const last = kept[kept.length - 1];
    if (last && h.from - last.from < MIN_HOLD_SEC) continue;
    if (last && Math.abs(h.x - last.x) < 0.05) continue; // no move worth a cut
    kept.push(h);
  }
  const out = kept.map((h) => ({
    id: randomUUID(),
    time: Math.round((h.from - segStart) * 1000) / 1000,
    focusX: Math.round(focusFor(h.x) * 1000) / 1000,
    focusY: shot.hold.focusY,
    zoom: shot.hold.zoom,
    aiReasoning: `script-aware: ${h.who || "subject"}`,
    isAiGenerated: true,
  }));
  // Unchanged if it lands where today's crop already is
  if (out.length === 1 && Math.abs(centreOf(out[0].focusX) - centreOf(shot.hold.focusX)) < 0.04) return null;
  return out;
}

/** The segment's keyframes with each changed shot's holds swapped in. */
export function mergeKeyframes(seg: DirectorSegment, replaced: Map<number, Keyframe[]>, shots: Shot[]): Keyframe[] {
  const mine = shots.filter((s) => s.segmentId === seg.id);
  const out: Keyframe[] = [];
  for (const kf of [...seg.keyframes].sort((a, b) => a.time - b.time)) {
    const shot = mine.find((s) => Math.abs(s.start - (seg.startTime + kf.time)) < 1e-3);
    const swap = shot ? replaced.get(shot.n) : undefined;
    if (swap) out.push(...swap);
    else out.push(kf);
  }
  return out.sort((a, b) => a.time - b.time);
}

const SYSTEM = `You frame scenes from a TV show for phones. Each 16:9 shot is cropped to a tall 9:16 window that shows about a third of the frame's width. For each shot you see one or two frames (in order) with today's crop drawn as a red box, the lines spoken during the shot (with the time each starts), and the cast.

Decide whom the crop should hold on:
- Hold on whoever is speaking. Work out who that is from the lines, the cast list and who is in frame.
- If the speaker changes during the shot and the two people are too far apart to share the crop, switch to the new speaker at the start of their line. Don't switch more often than every couple of seconds; for quick back-and-forth, hold on the one carrying the scene.
- With no one speaking, hold on the person reacting or the main action.
- If the red box already holds the right person well, answer keep.

x is the horizontal centre of the face (or the subject) in the frame, from 0 (left edge) to 1 (right edge). "from" is the time (seconds, as given) the hold starts: the shot's start for the first hold, or the start time of the line that triggers a switch.

Answer with JSON only:
{"shots":[{"n":<shot number>,"keep":<true|false>,"holds":[{"from":<seconds>,"x":<0-1>,"who":"<name or short description>"}],"why":"<short reason>"}]}`;

function userText(shots: Shot[], cast: string[]): string {
  const parts = [`Cast: ${cast.length ? cast.join("; ") : "unknown"}`, ""];
  for (const s of shots) {
    parts.push(`Shot ${s.n}: ${s.start.toFixed(2)}s to ${s.end.toFixed(2)}s, frames at ${s.frames.map((f) => `${f.toFixed(2)}s`).join(" and ")}`);
    parts.push(s.lines.length ? s.lines.map((l) => `  ${l.start.toFixed(2)}s: ${l.text}`).join("\n") : "  (no lines)");
  }
  return parts.join("\n");
}

async function frameWithBox(proxy: string, t: number, focusX: number, out: string, newFocusX?: number): Promise<void> {
  const box = (fx: number, color: string) => `drawbox=x=iw*${(centreOf(fx) - CROP_W / 2).toFixed(4)}:y=0:w=iw*${CROP_W.toFixed(4)}:h=ih:color=${color}@0.9:t=4`;
  const filters = ["scale=640:-2", box(focusX, "red")];
  if (newFocusX != null) filters.push(box(newFocusX, "lime"));
  await execFileAsync(FFMPEG, ["-v", "error", "-ss", t.toFixed(3), "-i", proxy, "-frames:v", "1", "-vf", filters.join(","), "-q:v", "4", "-y", out], { timeout: 60_000 });
}

async function inParallel<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

function parseReply(text: string): ShotDecision[] {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return [];
  try {
    const parsed = JSON.parse(m[0]) as { shots?: ShotDecision[] };
    return Array.isArray(parsed.shots) ? parsed.shots : [];
  } catch {
    return [];
  }
}

export async function runDirector(params: {
  bucket: string;
  proxyKey: string;
  projectId: string;
  segments: DirectorSegment[];
  sentences: Array<{ start: number; end: number; text: string }>;
  cast: string[];
}): Promise<{ segments: Record<string, { previous: Keyframe[]; next: Keyframe[] }>; shots: TrialShot[]; calls: number }> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "director-"));
  try {
    const proxy = path.join(dir, "proxy.mp4");
    const obj = await s3.send(new GetObjectCommand({ Bucket: params.bucket, Key: params.proxyKey }));
    await pipeline(obj.Body as Readable, fs.createWriteStream(proxy));

    const shots = shotsOf(params.segments, params.sentences);
    const framePath = (n: number, k: number) => path.join(dir, `s${n}_${k}.jpg`);
    await inParallel(
      shots.flatMap((s) => s.frames.map((t, k) => ({ s, t, k }))),
      6,
      async ({ s, t, k }) => frameWithBox(proxy, t, s.hold.focusX, framePath(s.n, k)),
    );

    const decisions = new Map<number, ShotDecision>();
    const batches: Shot[][] = [];
    for (let i = 0; i < shots.length; i += SHOTS_PER_CALL) batches.push(shots.slice(i, i + SHOTS_PER_CALL));
    let calls = 0;
    await inParallel(batches, 4, async (batch) => {
      const content: SporeLabsContentPart[] = [{ type: "text", text: userText(batch, params.cast) }];
      for (const s of batch) {
        for (let k = 0; k < s.frames.length; k++) {
          content.push({ type: "text", text: `Shot ${s.n}, frame ${k + 1}` });
          const b64 = (await fs.promises.readFile(framePath(s.n, k))).toString("base64");
          content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } });
        }
      }
      try {
        calls++;
        const result = await sporelabsChatCompletions({
          model: SPORELABS_SONNET_MODEL,
          messages: [
            { role: "system", content: SYSTEM },
            { role: "user", content },
          ],
          maxTokens: 2000,
          temperature: 0,
          timeoutMs: 120_000,
          attempts: 2,
        });
        for (const d of parseReply(String(result.content ?? ""))) decisions.set(Number(d.n), d);
      } catch (err) {
        console.warn("[Director] batch failed:", err instanceof Error ? err.message : err);
      }
    });

    const segStart = new Map(params.segments.map((s) => [s.id, s.startTime]));
    const replaced = new Map<number, Keyframe[]>();
    const trial: TrialShot[] = [];
    for (const s of shots) {
      const d = decisions.get(s.n);
      const holds = holdsFor(s, d, segStart.get(s.segmentId)!);
      const row: TrialShot = {
        n: s.n,
        segmentId: s.segmentId,
        start: s.start,
        end: s.end,
        changed: !!holds,
        why: String(d?.why ?? (d ? "" : "not checked")).slice(0, 160),
        who: (d?.holds ?? []).map((h) => String(h.who ?? "")).filter(Boolean).slice(0, 3),
      };
      if (holds) {
        replaced.set(s.n, holds);
        // A before/after still for review: today's crop red, the new first hold green
        const still = path.join(dir, `cmp_${s.n}.jpg`);
        await frameWithBox(proxy, s.frames[0], s.hold.focusX, still, holds[0].focusX).catch(() => undefined);
        if (fs.existsSync(still)) {
          row.stillKey = `framing-trials/${params.projectId}/${randomUUID()}.jpg`;
          await s3.send(
            new PutObjectCommand({ Bucket: params.bucket, Key: row.stillKey, Body: await fs.promises.readFile(still), ContentType: "image/jpeg" }),
          );
        }
      }
      trial.push(row);
    }

    const out: Record<string, { previous: Keyframe[]; next: Keyframe[] }> = {};
    for (const seg of params.segments) {
      out[seg.id] = { previous: seg.keyframes, next: mergeKeyframes(seg, replaced, shots) };
    }
    return { segments: out, shots: trial, calls };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
