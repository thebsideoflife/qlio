import assert from "node:assert/strict";
import { centreOf, focusFor, holdsFor, mergeKeyframes, shotsOf, type DirectorSegment } from "../services/framing-director/director";

const kf = (id: string, time: number, focusX = 0.5, zoom = 1) => ({ id, time, focusX, focusY: 0.5, zoom, isAiGenerated: true });
const seg: DirectorSegment = { id: "p1", startTime: 100, endTime: 112, keyframes: [kf("a", 0, 0.2), kf("b", 6, 0.8), kf("z", 11.5)] };
const shots = shotsOf([seg], [{ start: 101, end: 103, text: "Get off the bike!" }, { start: 104, end: 105.5, text: "No!" }]);
assert.equal(shots.length, 2, "a shot under a second is skipped");
assert.equal(shots[0].lines.length, 2);
assert.ok(Math.abs(centreOf(focusFor(0.3)) - 0.3) < 1e-9, "focus centres the crop on x");
assert.equal(focusFor(0.02), 0, "the crop stays inside the picture");

const switched = holdsFor(shots[0], { n: 1, keep: false, why: "", holds: [{ from: 100, x: 0.25, who: "Froy" }, { from: 104, x: 0.75, who: "owner" }] }, 100)!;
assert.deepEqual(switched.map((k) => k.time), [0, 4], "switch at the line start");
assert.equal(holdsFor(shots[0], { n: 1, keep: true, why: "", holds: [] }, 100), null);
const tooQuick = holdsFor(shots[0], { n: 1, keep: false, why: "", holds: [{ from: 100, x: 0.25, who: "a" }, { from: 100.5, x: 0.8, who: "b" }] }, 100)!;
assert.equal(tooQuick.length, 1, "holds at least 1.2s apart");
assert.equal(holdsFor(shots[0], { n: 1, keep: false, why: "", holds: [{ from: 100, x: centreOf(0.2), who: "a" }] }, 100), null, "same place as today is no change");

const merged = mergeKeyframes(seg, new Map([[1, switched]]), shots);
assert.deepEqual(merged.map((k) => k.time), [0, 4, 6, 11.5], "only the changed shot is swapped");
console.log("framing-director: 9 checks passed");
