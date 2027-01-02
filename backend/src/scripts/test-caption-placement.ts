import assert from "node:assert/strict";
import { burnedCaptionSettings, captionFilesWanted, effectiveCaptionStyle } from "../utils/caption-placement";
import { computeSegmentRenderFingerprint } from "../utils/segmentRenderFingerprint";

const style = { fontSize: 3, position: { x: 50, y: 85 }, maxWidth: 95 };
const base = { enabled: true, style };
const seg = { startTime: 0, endTime: 60 };
const gf = { aspectRatio: "9:16", enabled: true };
const fp = (cs: Record<string, unknown>) => computeSegmentRenderFingerprint(seg, cs as never, gf, "v1");

assert.deepEqual(effectiveCaptionStyle(style, "shorts").position, { x: 43.3, y: 56 });
assert.equal(effectiveCaptionStyle(style, "shorts").maxWidth, 77);
assert.equal(effectiveCaptionStyle({ ...style, maxWidth: 60 }, "shorts").maxWidth, 60, "never wider than Studio's");
assert.deepEqual(effectiveCaptionStyle(style, "studio"), style);
assert.equal(burnedCaptionSettings({ ...base, delivery: "files" }).enabled, false, "files only: nothing burned in");
assert.equal(burnedCaptionSettings({ ...base, delivery: "both" }).enabled, true);
assert.ok(captionFilesWanted({ delivery: "both" }) && !captionFilesWanted({}));
assert.equal(fp(base), fp({ ...base, delivery: "burned", placement: "studio" }), "defaults hash as before: no re-render storm");
assert.notEqual(fp(base), fp({ ...base, placement: "shorts" }), "Shorts placement re-renders");
assert.equal(fp({ ...base, delivery: "files" }), fp({ ...base, enabled: false }), "files only hashes as captions off");
console.log("caption-placement: 10 checks passed");
