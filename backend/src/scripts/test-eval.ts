/** Eval: delivered-vs-kept comparison, the reviewer's view of a cut, grouping by version. */
import assert from "node:assert/strict";
import { compareCuts } from "../services/eval/compare";
import { renderCutForReview } from "../services/eval/rubric";
import { groupItems } from "../handlers/evalCuts";

let checks = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); checks++; } catch (err) { console.error(`FAIL: ${name}`); throw err; }
};

check("an untouched cut is fully kept", () => {
  const cut = [{ start: 10, end: 70 }, { start: 100, end: 160 }];
  const c = compareCuts(cut, cut);
  assert.equal(c.keptRate, 1);
  assert.equal(c.timeAgreement, 1);
  assert.ok(c.untouched);
  assert.equal(c.added, 0);
});
check("drops, adds and edge moves are measured", () => {
  const delivered = [{ start: 10, end: 70 }, { start: 100, end: 160 }, { start: 200, end: 260 }];
  const current = [{ start: 12, end: 65 }, { start: 200, end: 260 }, { start: 300, end: 330 }];
  const c = compareCuts(delivered, current);
  assert.equal(c.kept, 2);
  assert.equal(c.dropped, 1);
  assert.equal(c.added, 1);
  assert.equal(c.maxEdgeMove, 5);
  assert.equal(c.medianEdgeMove, 1);
  assert.ok(!c.untouched);
  // ∩ = 53 + 60 = 113; ∪ = 180 + 143 - 113 = 210
  assert.ok(Math.abs(c.timeAgreement - 113 / 210) < 1e-9);
});
check("a segment only slightly overlapped is not 'kept'", () => {
  const c = compareCuts([{ start: 0, end: 100 }], [{ start: 80, end: 200 }]);
  assert.equal(c.kept, 0);
  assert.equal(c.added, 1);
});
check("the reviewer sees each segment's lines with context and cut-offs marked", () => {
  const lines = [
    { start: 0, end: 2, text: "Where were you?" },
    { start: 3, end: 4, text: "Out." },
    { start: 5, end: 9, text: "Out where, Tony?" },
    { start: 10, end: 12, text: "Nowhere." },
  ];
  const text = renderCutForReview([{ start: 2.5, end: 7, title: "The question" }], lines);
  assert.ok(text.includes("(before, not in the cut) Where were you?"));
  assert.ok(text.includes("  Out."));
  assert.ok(text.includes("Out where, Tony? [runs past the segment]"));
  assert.ok(text.includes("(after, not in the cut) Nowhere."));
  const two = renderCutForReview([{ start: 0, end: 4.5, title: "A" }, { start: 4.5, end: 12, title: "B" }], lines);
  assert.ok(two.includes("(before, also in segment 1) Out."), "a neighbour's lines are not repeats");
});
check("groups compare versions on edited cuts only", () => {
  const base = { assetId: "a", title: "t", source: "snapshot" as const, finishedAt: "", segments: 2 };
  const groups = groupItems([
    { ...base, projectId: "p1", promptVersion: "1.1.4", usedStoryMap: false, comparison: compareCuts([{ start: 0, end: 10 }], [{ start: 0, end: 5 }]) },
    { ...base, projectId: "p2", promptVersion: "1.1.4", usedStoryMap: false, comparison: compareCuts([{ start: 0, end: 10 }], [{ start: 0, end: 10 }]) },
    { ...base, projectId: "p3", promptVersion: "1.2.1", usedStoryMap: true, comparison: compareCuts([{ start: 0, end: 10 }], [{ start: 1, end: 10 }]) },
  ]);
  const old = groups.find((g) => g.key === "1.1.4")!;
  assert.equal(old.n, 2);
  assert.equal(old.timeAgreement, 0.5, "the untouched cut is left out of kept metrics");
  assert.ok(groups.find((g) => g.key === "1.2.1 + Story Map"));
});
console.log(`eval: ${checks} checks passed`);
