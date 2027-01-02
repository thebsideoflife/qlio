import assert from "node:assert/strict";
import { burnedCaptionSettings, captionFilesWanted, captionSettingsForTarget, effectiveCaptionStyle } from "../utils/caption-placement";
import { rendersField } from "../utils/renderTarget";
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
const shorts = captionSettingsForTarget({ ...base, delivery: "files" }, "youtube_shorts");
assert.equal(burnedCaptionSettings(shorts).enabled, true, "Shorts always burn captions in (YouTube gets no tracks)");
assert.deepEqual((burnedCaptionSettings(shorts).style as typeof style).position, { x: 43.3, y: 56 }, "Shorts place them clear of the player");
assert.equal(fp(captionSettingsForTarget({ ...base, placement: "shorts" }, "standard")), fp(base), "the Export page ignores Shorts placement");
assert.notEqual(fp(captionSettingsForTarget(base, "youtube_shorts")), fp(captionSettingsForTarget(base, "standard")), "two exports, two files");
assert.equal(rendersField("youtube_shorts"), "shortsRenders");
assert.equal(rendersField(undefined), "segmentRenders");
console.log("caption-placement: 16 checks passed");
