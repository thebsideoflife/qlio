import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cutIndex, snapHoldsToCuts } from "../services/framing-snap";

assert.equal(cutIndex([1, 2, 1, 40, 2, 1]), 4, "the first frame after the big step");
assert.equal(cutIndex([3, 4, 3, 5, 4, 3]), null, "no clear cut: leave the hold alone");

// A real file: 3 s of one picture then another, at 23.976 fps. The cut is frame 72.
const file = "/tmp/snap.mp4";
const ffmpeg = (() => { try { return execFileSync("which", ["ffmpeg"]).toString().trim(); } catch { return ""; } })();
if (ffmpeg && existsSync(file)) {
  const fps = 24000 / 1001;
  const run = async (startTime: number, late: number) => {
    const kfs = new Map([[0, [{ time: 0 }, { time: (72 + late - Math.round(startTime * fps)) / fps }]]]);
    const r = await snapHoldsToCuts({ ffmpeg, proxyUrl: file, fps, segments: [{ startTime, endTime: 6 }], keyframes: kfs, deadlineAt: Date.now() + 30_000 });
    return { frame: Math.round(kfs.get(0)![1].time * fps) + Math.round(startTime * fps), moved: r.moved };
  };
  (async () => {
    for (const late of [1, -1, 2]) {
      const { frame } = await run(0, late);
      assert.equal(frame, 72, `a hold ${late > 0 ? late + " late" : -late + " early"} moves onto the cut frame`);
    }
    const { frame, moved } = await run(0.5, 0);
    assert.equal(frame, 72, "already on the cut");
    assert.equal(moved, 0);
    console.log("framing-snap: 6 checks passed");
  })().catch((e) => { console.error(e); process.exit(1); });
} else {
  console.log("framing-snap: 2 checks passed (no ffmpeg here for the file test)");
}
