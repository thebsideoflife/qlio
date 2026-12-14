/** Joining titles: planning, plus the real FFmpeg commands on tiny clips. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  canStreamCopy,
  concatList,
  copyConcatArgs,
  finishArgs,
  joinedTitle,
  joinTarget,
  parseProbe,
  pieceArgs,
  planPieces,
  validateJoinIds,
  type ProbedSource,
} from "../services/join";

let checks = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); checks++; } catch (err) { console.error(`FAIL: ${name}`); throw err; }
};

const src = (over: Partial<NonNullable<ProbedSource["video"]>> = {}, audio: ProbedSource["audio"] = { codec: "aac", sampleRate: 48000, channels: 2 }): ProbedSource => ({
  duration: 60,
  video: { codec: "h264", width: 1920, height: 1080, fps: "30000/1001", pixFmt: "yuv420p", profile: "High", ...over },
  audio,
});

check("same-format sources join without re-encoding", () => {
  assert.ok(canStreamCopy([src(), src()]));
  assert.ok(!canStreamCopy([src(), src({ width: 1280, height: 720 })]), "different size");
  assert.ok(!canStreamCopy([src(), src({ fps: "25/1" })]), "different rate");
  assert.ok(!canStreamCopy([src(), src({}, null)]), "one has no audio");
  assert.ok(!canStreamCopy([src()]), "one source");
});
check("target keeps the first frame size, short side at most 1080", () => {
  assert.deepEqual(joinTarget([src({ width: 3840, height: 2160 })]), { width: 1920, height: 1080, fps: "30000/1001" });
  assert.deepEqual(joinTarget([src({ width: 1080, height: 1920 })]), { width: 1080, height: 1920, fps: "30000/1001" });
  assert.deepEqual(joinTarget([src({ width: 853, height: 480 })]), { width: 854, height: 480, fps: "30000/1001" });
});
check("pieces cover every source in order, at most 5 minutes each", () => {
  const pieces = planPieces([1500, 300]);
  assert.deepEqual(pieces.map((p) => [p.source, p.start, p.duration]), [[0, 0, 300], [0, 300, 300], [0, 600, 300], [0, 900, 300], [0, 1200, 300], [1, 0, 300]]);
  assert.deepEqual(pieces.map((p) => p.index), [0, 1, 2, 3, 4, 5]);
});
check("probe output is read", () => {
  const p = parseProbe({
    streams: [
      { codec_type: "video", codec_name: "h264", width: 1280, height: 720, r_frame_rate: "25/1", pix_fmt: "yuv420p", profile: "Main" },
      { codec_type: "video", codec_name: "mjpeg", disposition: { attached_pic: 1 } },
      { codec_type: "audio", codec_name: "aac", sample_rate: "44100", channels: 2 },
    ],
    format: { duration: "12.5" },
  });
  assert.equal(p.duration, 12.5);
  assert.equal(p.video?.width, 1280);
  assert.equal(p.audio?.sampleRate, 44100);
});
check("request checks and default names", () => {
  assert.equal(validateJoinIds(["a", "b"]), null);
  assert.ok(validateJoinIds(["a"]));
  assert.ok(validateJoinIds(["a", "a"]));
  assert.equal(joinedTitle(["Part 1.mp4", "Part 2.mov"]), "Part 1 + Part 2");
  assert.equal(joinedTitle(["A", "B", "C"]), "A + 2 more");
  assert.equal(concatList(["/tmp/it's.mp4"]), "file '/tmp/it'\\''s.mp4'\n");
});

/* ---- Real FFmpeg ---------------------------------------------------------- */
const dir = mkdtempSync(path.join(tmpdir(), "join-"));
const ff = (args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args]);
const probe = (file: string) =>
  parseProbe(JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file]).toString()));
const frames = (file: string) =>
  Number(execFileSync("ffprobe", ["-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", file]).toString().trim());
const make = (name: string, size: string, rate: number, seconds: number, audio: boolean) => {
  const out = path.join(dir, name);
  ff([
    "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=${rate}:duration=${seconds}`,
    ...(audio ? ["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=44100:duration=${seconds}`] : []),
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", ...(audio ? ["-c:a", "aac", "-shortest"] : []),
    out,
  ]);
  return out;
};
try {
  const a1 = make("a1.mp4", "640x360", 30, 3, true);
  const a2 = make("a2.mp4", "640x360", 30, 2, true);
  const b = make("b.mp4", "1280x720", 25, 2.6, false);

  check("copy path: same-format clips become one file", () => {
    const probes = [probe(a1), probe(a2)];
    assert.ok(canStreamCopy(probes));
    writeFileSync(path.join(dir, "copy.txt"), concatList([a1, a2]));
    const out = path.join(dir, "copy.mp4");
    ff(copyConcatArgs(path.join(dir, "copy.txt"), out));
    const joined = probe(out);
    assert.ok(Math.abs(joined.duration - 5) < 0.15, `duration ${joined.duration}`);
    assert.equal(frames(out), 150);
    assert.ok(joined.audio);
  });

  check("normalize path: different sizes, rates and a silent clip", () => {
    const probes = [probe(a1), probe(b)];
    assert.ok(!canStreamCopy(probes));
    const target = joinTarget(probes);
    const pieces = planPieces(probes.map((p) => p.duration), 1); // 1 s pieces to exercise the seams
    assert.equal(pieces.length, 6);
    const files = pieces.map((piece) => {
      const out = path.join(dir, `piece-${piece.index}.mkv`);
      ff(pieceArgs([a1, b][piece.source], piece, target, probes[piece.source].audio !== null, out));
      return out;
    });
    writeFileSync(path.join(dir, "pieces.txt"), concatList(files));
    const out = path.join(dir, "joined.mp4");
    ff(finishArgs(path.join(dir, "pieces.txt"), out));
    const joined = probe(out);
    assert.equal(joined.video?.width, 640);
    assert.equal(joined.video?.height, 360);
    assert.equal(joined.audio?.codec, "aac");
    assert.equal(joined.audio?.channels, 2);
    assert.ok(Math.abs(joined.duration - 5.6) < 0.15, `duration ${joined.duration}`);
    assert.ok(Math.abs(frames(out) - 168) <= 2, `frames ${frames(out)}`);
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`join: ${checks} checks passed`);
