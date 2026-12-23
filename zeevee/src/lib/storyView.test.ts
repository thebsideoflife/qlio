import assert from "node:assert/strict";
import { characterLanes, coverage, cutPaceCurve, loudnessCurve, nameKeys, segmentsWith, unitsForRange } from "./storyView";
import type { StoryMap, StoryUnit } from "../services/api";

let checks = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); checks++; } catch (err) { console.error(`FAIL: ${name}`); throw err; }
};

const unit = (id: string, outerStart: number, outerEnd: number, who: string[], title = id): StoryUnit => ({
  id, first: "S1", last: "S1", title, summary: "", who, where: null, storyline: null, role: "rising",
  standalone: 3, strength: 3, hook: null, payoff: null, spoiler: false, needsVisual: false, notes: null,
  start: outerStart + 1, end: outerEnd - 1, outerStart, outerEnd, edgeIn: "clean", edgeOut: "clean",
});
const sentence = (start: number, text: string) => ({ id: `S${start}`, index: start, start, end: start + 2, text, gapBefore: 1, gapAfter: 1, complete: true });
const map: StoryMap = {
  version: 3, assetId: "a", createdAt: "", model: "", duration: 300, logline: "", kind: "scripted_drama", tone: "",
  characters: [
    { name: "Reggie Lampert", description: "the widow" },
    { name: "Peter Joshua", description: "the stranger" },
    { name: "Tex", description: "a pursuer" },
  ],
  storylines: [], ending: null, moments: [], repairs: [], dialogueCoverage: 0.5,
  units: [unit("U1", 0, 100, ["Reggie", "Peter"]), unit("U2", 100, 200, ["Reggie"]), unit("U3", 200, 300, ["Tex", "Reggie"])],
  sentences: [sentence(10, "Reggie, wait!"), sentence(150, "Where is Peter?"), sentence(250, "Tex is gone.")],
};

check("name keys keep the distinctive parts", () => {
  assert.deepEqual(nameKeys("Peter Joshua (Cary Grant)"), ["peter joshua", "peter", "joshua"]);
  assert.deepEqual(nameKeys("Mr. Bartholomew"), ["mr. bartholomew", "bartholomew"]);
});
check("character lanes: spans from units, mentions from lines, ranked by the index", () => {
  const lanes = characterLanes(map);
  assert.deepEqual(lanes.map((l) => l.name), ["Reggie Lampert", "Peter Joshua", "Tex"]);
  assert.equal(lanes[0].presence, 1);
  assert.equal(lanes[0].screen, 100);
  assert.equal(lanes[0].index, 100, "no fame known: importance and screen time carry it");
  assert.deepEqual(lanes[0].mentions, [10]);
  assert.deepEqual(lanes[1].mentions, [150]);
});
check("fame moves the index: a famous performer outranks an equal unknown", () => {
  const cast = [
    { character: "Peter Joshua", performer: "Cary Grant", billing: 0, views: 3_000_000, fame: 83 },
    { character: "Tex", performer: "Nobody", billing: 9, views: 2_000, fame: 0 },
  ];
  const lanes = characterLanes(map, 8, cast);
  const peter = lanes.find((l) => l.name === "Peter Joshua")!;
  const tex = lanes.find((l) => l.name === "Tex")!;
  assert.equal(peter.fame, 83);
  assert.equal(tex.fame, 0);
  assert.ok(peter.index > tex.index);
  assert.ok(lanes.every((l) => l.index >= 0 && l.index <= 100));
});
check("coverage and segment counts for the cut", () => {
  const cut = [{ start: 0, end: 50 }, { start: 210, end: 260 }];
  const [reggie, peter, tex] = characterLanes(map);
  assert.equal(coverage(reggie.spans, cut), 100 / 300);
  assert.equal(segmentsWith(peter, cut), 1);
  assert.equal(segmentsWith(tex, cut), 1);
});
check("a dragged range becomes whole units", () => {
  const pick = unitsForRange(map, 80, 230)!;
  assert.deepEqual([pick.first.id, pick.last.id], ["U2", "U2"], "U1 and U3 are mostly outside");
  const wide = unitsForRange(map, 40, 260)!;
  assert.deepEqual([wide.first.id, wide.last.id], ["U1", "U3"]);
  assert.equal(wide.start, 1);
  assert.equal(wide.end, 299);
  const tap = unitsForRange(map, 120, 125)!;
  assert.equal(tap.first.id, "U2", "a short drag takes the unit under it");
});
check("curves are 0–1 on a fixed grid", () => {
  const loud = loudnessCurve(Array.from({ length: 300 }, (_, i) => (i < 150 ? -40 : -15)), 300, 30)!;
  assert.equal(loud.values.length, 30);
  assert.ok(loud.values.every((v) => v >= 0 && v <= 1));
  assert.ok(loud.values[25] > loud.values[5]);
  const pace = cutPaceCurve([10, 20, 30, 40, 250], 300, 30)!;
  assert.ok(pace.values[2] > pace.values[20]);
});
console.log(`story-view: ${checks} checks passed`);
