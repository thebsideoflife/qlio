/** The cut planner and the runbook checks, on a synthetic 20-minute title. */
import assert from "node:assert/strict";
import { buildSentences, type Word } from "../services/story-map/sentences";
import { normalizeStoryMap } from "../services/story-map/build";
import { isVerbatim, quotedText, titleCase } from "../services/story-map/quotes";
import { planCut, sceneWindows } from "../services/cut-plan/plan";
import { checkCut } from "../services/cut-plan/check";
import { DEFAULT_CUT_SETTINGS } from "../services/runbooks/seed";
import { mergeSettings, validateCutSettings } from "../services/runbooks/store";

let checks = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); checks++; } catch (err) { console.error(`FAIL: ${name}`); throw err; }
};

const WORDS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima", "mike", "november", "oscar", "papa", "quebec", "romeo", "sierra", "tango"];
function say(start: number, line: string): Word[] {
  return line.split(" ").map((value, i) => ({ start: start + i * 0.3, end: start + i * 0.3 + 0.25, value }));
}

// 20 units of 10 lines, ~58 s each; the last unit is the end credits
const words: Word[] = [];
const cuts: number[] = [];
let t = 2;
for (let u = 0; u < 20; u++) {
  for (let k = 0; k < 10; k++) {
    const q = k % 3 === 2;
    const line = `${q ? "Where did" : "Then"} ${WORDS[u]} ${WORDS[k]} take the case${q ? "?" : "."}`;
    words.push(...say(t, line));
    const end = t + (line.split(" ").length - 1) * 0.3 + 0.25;
    t = end + (k === 9 ? 2.5 : 1.4);
    cuts.push(Math.round((end + 0.4) * 100) / 100);
  }
}
const duration = t + 3;
const sentences = buildSentences(words, duration);
const sid = (u: number, k: number) => `S${u * 10 + k + 1}`;
const units = Array.from({ length: 20 }, (_, u) => ({
  first: sid(u, 0),
  last: sid(u, 9),
  title: `Unit ${u + 1}`,
  summary: "",
  who: [],
  role: u === 19 ? "credits" : "rising",
  standalone: 3,
  strength: u % 4 === 1 ? 2 : 4,
  feel: "tense",
  contribution: u === 19 ? "plumbing" : u % 4 === 1 ? "connective" : u % 4 === 3 ? "supporting" : "core",
  endsOn: u % 2 === 0 ? "unresolved" : "resolved",
  endsWith: "a question hangs",
  cutBefore: [{ sentence: sid(u, 6), why: "the answer is next" }],
  quotes: [{ sentence: sid(u, 2), text: `Where did ${WORDS[u]} ${WORDS[2]} take the case` }],
  opener: u % 3 === 0 ? "weak" : "strong",
  hook: sid(u, 1),
}));
const map = normalizeStoryMap(
  {
    logline: "Test",
    kind: "scripted_drama",
    units,
    moments: [
      { sentence: sid(5, 4), kind: "reveal", why: "the clue", storyPoint: true },
      { sentence: sid(13, 3), kind: "reveal", why: "the turn", storyPoint: true },
    ],
    keepLevel: { level: 2, why: "slow transitions" },
  },
  { assetId: "a", title: "T", duration, words },
  sentences,
  "m",
);

check("the map keeps the v4 cut fields", () => {
  assert.equal(map.units[0].contribution, "core");
  assert.equal(map.units[0].cutBefore[0].sentence, sid(0, 6));
  assert.equal(map.units[0].quotes.length, 1);
  assert.equal(map.keepLevel?.level, 2);
  assert.equal(map.moments.filter((m) => m.storyPoint).length, 2);
});
check("a quote the model reworded is dropped from the map", () => {
  const m2 = normalizeStoryMap({ units: [{ ...units[0], last: sid(19, 9), quotes: [{ sentence: sid(0, 2), text: "Where did the case go" }] }] }, { assetId: "a", title: "T", duration, words }, sentences, "m");
  assert.equal(m2.units[0].quotes.length, 0);
});
check("verbatim: case and punctuation don't count, order and words do", () => {
  assert.ok(isVerbatim("you lied to me", "You lied to me, Peter!"));
  assert.ok(!isVerbatim("me to lied you", "You lied to me."));
  assert.equal(titleCase("you lied to me from the start"), "You Lied to Me From the Start");
  assert.equal(quotedText('"Hello There"'), "Hello There");
  assert.equal(quotedText("Hello"), null);
});
check("settings validate and merge field by field", () => {
  assert.deepEqual(validateCutSettings(DEFAULT_CUT_SETTINGS), []);
  const merged = mergeSettings(DEFAULT_CUT_SETTINGS, { scene: { max: 240 } });
  assert.equal(merged.scene.max, 240);
  assert.equal(merged.scene.min, 50);
  assert.ok(validateCutSettings(mergeSettings(DEFAULT_CUT_SETTINGS, { scene: { min: 300 } })).length > 0);
});
check("the producer's longest scene caps the windows, with the runbook's 10 s", () => {
  const w = sceneWindows(DEFAULT_CUT_SETTINGS, 90);
  assert.equal(w.standard.max, 100);
  assert.ok(w.standard.min < w.standard.max);
  assert.ok(w.opening.every((o) => o.max <= 100));
});

const plan = planCut({ map, cuts, settings: DEFAULT_CUT_SETTINGS, level: 2 });
const segs = plan.scenes.map((s, i) => ({ id: `g${i}`, startTime: s.start, endTime: s.end, title: s.title }));

check("scenes are in order, never overlap, and never cut through a line", () => {
  assert.ok(plan.scenes.length >= 6);
  for (let i = 1; i < plan.scenes.length; i++) assert.ok(plan.scenes[i].start >= plan.scenes[i - 1].end - 1e-6);
  for (const s of plan.scenes) for (const x of map.sentences) {
    assert.ok(!(x.start + 0.08 < s.start && s.start < x.end - 0.08), `start ${s.start} inside ${x.id}`);
    assert.ok(!(x.start + 0.08 < s.end && s.end < x.end - 0.08), `end ${s.end} inside ${x.id}`);
  }
});
check("credits go; the keep level lands in its range", () => {
  assert.ok(plan.dropped.some((d) => d.unit === "U20"), "credits dropped");
  assert.ok(plan.retained >= 0.75 && plan.retained <= 0.93, `retained ${plan.retained}`);
  assert.ok(plan.dropped.every((d) => d.unit !== "U6" && d.unit !== "U14"), "units with story points stay");
});
check("story points are kept", () => {
  assert.equal(plan.storyPoints.kept, plan.storyPoints.total);
  assert.equal(plan.storyPoints.total, 2);
});
check("scenes 1–3 use the shorter opening windows; the rest the standard one", () => {
  const w = sceneWindows(DEFAULT_CUT_SETTINGS);
  plan.scenes.slice(0, 3).forEach((s, i) => {
    const L = s.end - s.start;
    assert.ok(L <= w.opening[i].max + DEFAULT_CUT_SETTINGS.openingHookOverrunSec + 0.5, `scene ${i + 1} is ${L}`);
  });
  for (const s of plan.scenes.slice(3, -1)) assert.ok(s.end - s.start <= w.standard.max + 0.5 && s.end - s.start >= 30, `${s.end - s.start}`);
});
check("most breaks land right before an answer", () => {
  assert.ok(plan.hookCoverage.onHook / plan.hookCoverage.breaks >= 0.5, JSON.stringify(plan.hookCoverage));
  assert.ok(["hook", "unresolved"].includes(plan.scenes[0].endsOn), "Scene 1 ends on unresolved tension");
});
check("titles are verbatim quotes from their scene, never reused", () => {
  const quoted = plan.scenes.filter((s) => s.quoted);
  assert.ok(quoted.length >= plan.scenes.length - 2);
  assert.ok(quoted.every((s) => !/\.["”]$/.test(s.title)), "no trailing full stop");
  const keys = new Set(quoted.map((s) => s.title.toLowerCase()));
  assert.equal(keys.size, quoted.length);
});
check("the planner's own cut passes the runbook checks", () => {
  const res = checkCut(segs, map, DEFAULT_CUT_SETTINGS, { level: 2, decisions: [] });
  assert.deepEqual(res.blocking, []);
  assert.ok(res.summary.includes("story points 2/2"));
});
check("checks block a dropped story point until a reason is recorded", () => {
  const sp = map.sentences.find((s) => s.id === sid(5, 4))!;
  const without = segs.filter((g) => !(sp.start >= g.startTime && sp.end <= g.endTime));
  const res = checkCut(without, map, DEFAULT_CUT_SETTINGS, { level: 2, decisions: [] });
  assert.ok(res.blocking.some((b) => b.includes(sid(5, 4))));
  const ok = checkCut(without, map, DEFAULT_CUT_SETTINGS, {
    level: 2,
    decisions: [
      { kind: "drop_story_point", ref: sid(5, 4), reason: "nothing depends on it", at: "" },
      { kind: "keep_level", ref: null, reason: "fine", at: "" },
    ],
  });
  assert.ok(!ok.blocking.some((b) => b.includes(sid(5, 4))));
});
check("checks block a quoted title that isn't spoken in the scene, and a mid-line edge", () => {
  const bad = segs.map((g, i) => (i === 1 ? { ...g, title: '"Nobody Said This"' } : g));
  assert.ok(checkCut(bad, map, DEFAULT_CUT_SETTINGS, { level: 2, decisions: [] }).blocking.some((b) => b.includes("aren't spoken")));
  const s = map.sentences[30];
  const clipped = segs.map((g, i) => (i === 2 ? { ...g, startTime: (s.start + s.end) / 2 } : g));
  assert.ok(checkCut(clipped, map, DEFAULT_CUT_SETTINGS, { level: 2, decisions: [] }).blocking.some((b) => b.includes("inside the line")));
});
check("Everything keeps nearly all of it; Distill drops non-core material", () => {
  const all = planCut({ map, cuts, settings: DEFAULT_CUT_SETTINGS, level: 1 });
  assert.ok(all.retained >= 0.9, `${all.retained}`);
  assert.deepEqual(all.dropped.map((d) => d.unit), ["U20"]);
  const distill = planCut({ map, cuts, settings: DEFAULT_CUT_SETTINGS, level: 4 });
  assert.ok(distill.dropped.length > plan.dropped.length);
  assert.ok(distill.notes.some((n) => n.includes("core story")), "says the level can't be reached without core cuts");
});
check("a shorter longest-scene setting gives more, shorter scenes", () => {
  const short = planCut({ map, cuts, settings: DEFAULT_CUT_SETTINGS, level: 2, longestScene: 70 });
  assert.ok(short.scenes.length > plan.scenes.length);
  for (const s of short.scenes.slice(3)) assert.ok(s.end - s.start <= 80.5, `${s.end - s.start}`);
});
check("a map without the v4 fields still plans, and says so", () => {
  const old = { ...map, units: map.units.map((u) => ({ ...u, contribution: null, cutBefore: [], quotes: [], opener: null, endsOn: null })), moments: [] };
  const p = planCut({ map: old, cuts, settings: DEFAULT_CUT_SETTINGS, level: 2 });
  assert.ok(p.scenes.length > 0);
  assert.ok(p.notes.some((n) => n.includes("rebuild")));
});

if (process.env.PEEK) for (const s of plan.scenes) console.log(s.start.toFixed(1), s.end.toFixed(1), Math.round(s.end - s.start), s.endsOn, s.title, s.flags.join("; "));
if (process.env.PEEK) console.log(JSON.stringify({ retained: plan.retained, hooks: plan.hookCoverage, sweep: plan.sweep, first: plan.firstHookSec }));
console.log(`cut-plan: ${checks} checks passed`);
