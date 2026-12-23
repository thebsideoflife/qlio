/** Camera cuts: parsing, cleaning, lookup, and a real FFmpeg scan of a clip with known cuts. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cleanCuts, cutInWindow, loudnessArgs, nearestCut, parseLoudness, parseSceneOutput, sceneDetectArgs } from "../services/shots/detect";

let checks = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); checks++; } catch (err) { console.error(`FAIL: ${name}`); throw err; }
};

check("parses FFmpeg's metadata print", () => {
  const out = "frame:0    pts:61440   pts_time:5.12\nlavfi.scene_score=0.512\nframe:1    pts:122880  pts_time:10.24\nlavfi.scene_score=0.9\n";
  assert.deepEqual(parseSceneOutput(out), [{ t: 5.12, score: 0.512 }, { t: 10.24, score: 0.9 }]);
});
check("flashes collapse to the strongest detection; times snap to frames", () => {
  const cuts = cleanCuts([{ t: 5.0, score: 0.4 }, { t: 5.2, score: 0.8 }, { t: 9.01, score: 0.5 }, { t: 0, score: 1 }], 25, 20);
  assert.deepEqual(cuts, [5.2, 9.0]);
});
check("nearest cut and cut-in-window lookups", () => {
  const cuts = [3, 7.5, 12];
  assert.equal(nearestCut(cuts, 7.2, 0.5), 7.5);
  assert.equal(nearestCut(cuts, 9, 0.5), null);
  assert.equal(cutInWindow(cuts, 6, 8, 6.2), 7.5);
  assert.equal(cutInWindow(cuts, 8, 11, 9), null);
  // The nearest cut overall is outside the window: the one inside still counts
  assert.equal(cutInWindow([19.5, 30], 23.85, 40, 23.9), 30);
});

const dir = mkdtempSync(path.join(tmpdir(), "shots-"));
try {
  // Four shots of different test patterns: cuts at 2, 4.4 and 6 seconds
  const clip = path.join(dir, "cuts.mp4");
  execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=2",
    "-f", "lavfi", "-i", "smptebars=size=640x360:rate=25:duration=2.4",
    "-f", "lavfi", "-i", "mandelbrot=size=640x360:rate=25",
    "-f", "lavfi", "-i", "color=c=red:size=640x360:rate=25:duration=2",
    "-filter_complex", "[2]trim=duration=1.6,setpts=PTS-STARTPTS[m];[0][1][m][3]concat=n=4:v=1[v]",
    "-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", clip,
  ]);
  check("a real scan finds exactly the three cuts", () => {
    const out = execFileSync("ffmpeg", sceneDetectArgs(clip)).toString();
    const cuts = cleanCuts(parseSceneOutput(out), 25, 8);
    assert.deepEqual(cuts, [2, 4.4, 6], `found ${cuts.join(", ")}`);
  });
  check("loudness: one value per second, rising with the volume, silence at -90", () => {
    const tone = path.join(dir, "tone.m4a");
    // 2 s silence, 2 s quiet tone, 2 s loud tone
    execFileSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo:d=2",
      "-f", "lavfi", "-i", "sine=f=440:r=44100:d=2,volume=0.05",
      "-f", "lavfi", "-i", "sine=f=440:r=44100:d=2,volume=0.8",
      "-filter_complex", "[0][1][2]concat=n=3:v=0:a=1[a]", "-map", "[a]", "-c:a", "aac", tone,
    ]);
    const levels = parseLoudness(execFileSync("ffmpeg", loudnessArgs(tone)).toString());
    assert.ok(levels.length >= 6 && levels.length <= 7, `${levels.length} seconds`);
    assert.ok(levels[0] < -60, `silence ${levels[0]}`);
    assert.ok(levels[2] > -60 && levels[2] < levels[4] - 15, `quiet ${levels[2]} loud ${levels[4]}`);
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`shots: ${checks} checks passed`);
