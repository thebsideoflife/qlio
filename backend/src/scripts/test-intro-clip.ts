/** The intro clip: which parts get it, and that parts without it keep their render fingerprint. */
import assert from "node:assert/strict";
import { firstSegmentIdOf, introForSegment, parseIntroClip } from "../utils/introClip";
import { computeSegmentRenderFingerprint, RENDER_PIPELINE_VERSION } from "../utils/segmentRenderFingerprint";

const seg = { startTime: 10, endTime: 70 };
const cs = { enabled: false, style: {} };
const gf = { aspectRatio: "9:16", enabled: true };
const clip = parseIntroClip({ key: "intro-clips/p1/a.mp4", name: "Open", durationSec: 4.2, placement: "every" }, "p1")!;

assert.ok(clip, "a valid clip parses");
assert.equal(parseIntroClip({ key: "intro-clips/other/a.mp4", durationSec: 4 }, "p1"), null, "another project's file is refused");
assert.equal(parseIntroClip({ key: "intro-clips/p1/a.mp4", durationSec: 45 }, "p1"), null, "over 30 s is refused");
assert.equal(firstSegmentIdOf([{ id: "b", startTime: 50 }, { id: "a", startTime: 5 }]), "a");
assert.ok(introForSegment(clip, "x", "a"), "every part gets an 'every' clip");
const first = { ...clip, placement: "first" as const };
assert.ok(introForSegment(first, "a", "a"), "the first part gets a 'first' clip");
assert.equal(introForSegment(first, "b", "a"), null, "other parts don't");

const plain = computeSegmentRenderFingerprint(seg, cs, gf, null);
assert.equal(computeSegmentRenderFingerprint(seg, cs, gf, null, RENDER_PIPELINE_VERSION, null), plain, "no clip: the fingerprint is unchanged");
const withClip = computeSegmentRenderFingerprint(seg, cs, gf, null, RENDER_PIPELINE_VERSION, introForSegment(clip, "x", "a"));
assert.notEqual(withClip, plain, "a clip changes the fingerprint");
const otherClip = computeSegmentRenderFingerprint(seg, cs, gf, null, RENDER_PIPELINE_VERSION, { key: "intro-clips/p1/b.mp4", durationSec: 4.2 });
assert.notEqual(otherClip, withClip, "a different clip changes it again");
console.log("intro-clip: 10 checks passed");
