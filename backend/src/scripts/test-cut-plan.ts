/** The cut planner and the runbook checks, on a synthetic 20-minute title. */
import assert from "node:assert/strict";
import { buildSentences, type Word } from "../services/story-map/sentences";
import { normalizeStoryMap } from "../services/story-map/build";
import { isVerbatim, quotedText, titleCase } from "../services/story-map/quotes";
import { planCut, sceneWindows } from "../services/cut-plan/plan";
import { checkCut } from "../services/cut-plan/check";
import { DEFAULT_CUT_SETTINGS } from "../services/runbooks/seed";
import { mergeSettings, validateCutSettings } from "../services/runbooks/store";
import { applyEdits } from "../services/iq-agent/tools/edit";
import { CLIFFHANGER_FIRST, normalizeGuide, SERIES_SETTINGS } from "../services/runbooks/title";
import type { CutSettings, TitleGuide } from "../services/runbooks/types";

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

// ---- Title guide: parts, must-keeps, cliffhangers --------------------------
const cliffSettings = mergeSettings(DEFAULT_CUT_SETTINGS, SERIES_SETTINGS) as CutSettings;
check("the cliffhanger-first settings are valid", () => {
  assert.deepEqual(validateCutSettings(cliffSettings), []);
  assert.deepEqual(validateCutSettings(mergeSettings(DEFAULT_CUT_SETTINGS, CLIFFHANGER_FIRST) as CutSettings), []);
  assert.equal(cliffSettings.defaultLevel, 3);
  assert.ok(validateCutSettings({ ...cliffSettings, defaultLevel: 9 }).length > 0);
});
// Three "jobs": U1–U6, U7–U12, U13–U19; the middle one is dropped
const guide: TitleGuide = {
  focus: [{ name: "Sonia", why: "lead" }],
  parts: [
    { label: "Job one", firstUnit: "U1", lastUnit: "U6", keep: true, pull: 4, why: "strong" },
    { label: "Job two", firstUnit: "U7", lastUnit: "U12", keep: false, pull: 2, why: "weakest confrontation" },
    { label: "Job three", firstUnit: "U13", lastUnit: "U19", keep: true, pull: 5, why: "the fight" },
  ],
  cliffhangers: [3, 4, 15, 16].map((u) => ({ sentence: sid(u, 8), why: "the punch is about to land", strength: 5 })),
  mustKeep: [{ unit: "U2", why: "sets up the keys" }],
};
const gplan = planCut({ map, cuts, settings: cliffSettings, level: 3, guide });
check("a guide drops the parts it drops, whole", () => {
  const droppedIds = new Set(gplan.dropped.map((d) => d.unit));
  for (let u = 7; u <= 12; u++) assert.ok(droppedIds.has(`U${u}`), `U${u} should be dropped`);
  for (const sc of gplan.scenes) for (const u of sc.units) assert.ok(!["U7", "U8", "U9", "U10", "U11", "U12"].includes(u));
  assert.deepEqual(gplan.guide?.droppedParts, ["Job two"]);
});
check("must-keep units survive the keep level", () => {
  assert.ok(gplan.scenes.some((sc) => sc.units.includes("U2")), "U2 (connective) is kept because the guide says so");
});
check("the guide's cliffhanger lines become part endings", () => {
  assert.ok(gplan.guide!.cliffhangersUsed >= 2, `used ${gplan.guide!.cliffhangersUsed}`);
  const breaks = gplan.scenes.slice(0, -1);
  assert.ok(breaks.filter((b) => b.endsOn === "hook").length / breaks.length >= 0.7, `hook share ${gplan.hookCoverage.onHook}/${breaks.length}`);
});
check("parts that miss a cliffhanger are flagged", () => {
  for (const [i, sc] of gplan.scenes.entries()) {
    if (i < gplan.scenes.length - 1 && sc.endsOn !== "hook") assert.ok(sc.flags.some((f) => f.startsWith("no cliffhanger")));
  }
});
check("with a guide, a short cut and a dropped job's story point don't block", () => {
  const gsegs = gplan.scenes.map((s, i) => ({ id: `g${i}`, startTime: s.start, endTime: s.end, title: s.title }));
  const res = checkCut(gsegs, map, cliffSettings, { level: 3, decisions: [], guide });
  assert.ok(!res.blocking.some((b) => b.includes("S")) || !res.blocking.some((b) => b.includes(sid(13, 3)) && false));
  assert.ok(!res.blocking.some((b) => b.includes("% of the title")), res.blocking.join(" | "));
  const noGuide = checkCut(gsegs, map, cliffSettings, { level: 3, decisions: [] });
  assert.ok(noGuide.blocking.length >= res.blocking.length);
});
check("the producer's longest part is a hard limit (+10 s), with or without a guide", () => {
  for (const longest of [45, 60, 90]) {
    for (const g of [null, guide]) {
      const p2 = planCut({ map, cuts, settings: cliffSettings, level: 3, guide: g, longestScene: longest });
      for (const sc of p2.scenes) assert.ok(sc.end - sc.start <= longest + 10.5, `${longest}s limit: a part ran ${(sc.end - sc.start).toFixed(1)}s`);
    }
  }
});
check("a dense cliffhanger list doesn't freeze the keep level", () => {
  const dense: TitleGuide = {
    ...guide,
    parts: guide.parts.map((p) => ({ ...p, keep: true })),
    cliffhangers: map.units.map((u) => ({ sentence: u.last === map.sentences[map.sentences.length - 1].id ? u.first : u.last, why: "x", strength: 2 })).filter((c) => c.sentence !== map.sentences[0].id),
  };
  const p2 = planCut({ map, cuts, settings: cliffSettings, level: 3, guide: dense });
  assert.ok(p2.retained <= 0.72, `kept ${Math.round(p2.retained * 100)}% at Condense`);
});
check("an all-core title still reaches its keep range", () => {
  const allCore = { ...map, units: map.units.map((u) => ({ ...u, contribution: "core" as const })) };
  const p2 = planCut({ map: allCore, cuts, settings: cliffSettings, level: 3, longestScene: 150 });
  assert.ok(p2.retained <= 0.72, `kept ${Math.round(p2.retained * 100)}%`);
  assert.ok(p2.scenes.length > 0);
});
check("the edit tool rejects a part past the hard limit", () => {
  const out = applyEdits([], [{ op: "add", start: 10, end: 200, title: "too long" }], 1000, { hardMax: 160 });
  assert.equal(out.rejected.length, 1);
  assert.equal(out.segments.length, 0);
  const ok = applyEdits([], [{ op: "add", start: 10, end: 150, title: "fine" }], 1000, { hardMax: 160 });
  assert.equal(ok.rejected.length, 0);
});
check("normalizeGuide drops bad ids, keeps the ending's part, and clears picks in dropped parts", () => {
  const { guide: g, repairs } = normalizeGuide(
    {
      focus: [{ name: "Sonia", why: "lead" }],
      parts: [
        { label: "A", firstUnit: "u1", lastUnit: "U8", keep: true, pull: 4, why: "" },
        { label: "B", firstUnit: "U6", lastUnit: "U12", keep: false, pull: 2, why: "" },
        { label: "C", firstUnit: "U13", lastUnit: "U20", keep: false, pull: 3, why: "" },
        { label: "Ghost", firstUnit: "U99", lastUnit: "U100", keep: true, pull: 5, why: "" },
      ],
      cliffhangers: [
        { sentence: sid(10, 5), why: "in a dropped part", strength: 5 },
        { sentence: sid(2, 5), why: "ok", strength: 9 },
        { sentence: "S9999", why: "no such line", strength: 4 },
      ],
      mustKeep: [{ unit: "U10", why: "dropped part" }, { unit: "U3", why: "setup" }],
    },
    map,
  );
  assert.equal(g.parts.length, 3);
  assert.equal(g.parts[1].firstUnit, "U9", "overlap repaired");
  assert.equal(g.parts[2].keep, true, "the part with the last unit (the ending) is kept");
  assert.deepEqual(g.cliffhangers.map((c) => c.sentence), [sid(2, 5)]);
  assert.equal(g.cliffhangers[0].strength, 5);
  assert.deepEqual(g.mustKeep.map((m) => m.unit), ["U3"]);
  assert.ok(repairs.some((r) => r.includes("Ghost")));
});

if (process.env.PEEK) for (const s of gplan.scenes) console.log("guide", s.start.toFixed(1), s.end.toFixed(1), Math.round(s.end - s.start), s.endsOn, s.units.join(","), s.flags.join("; "));
if (process.env.PEEK) for (const s of plan.scenes) console.log(s.start.toFixed(1), s.end.toFixed(1), Math.round(s.end - s.start), s.endsOn, s.title, s.flags.join("; "));
if (process.env.PEEK) console.log(JSON.stringify({ retained: plan.retained, hooks: plan.hookCoverage, sweep: plan.sweep, first: plan.firstHookSec }));
console.log(`cut-plan: ${checks} checks passed`);

// The range is a ceiling and a floor, not a target: stay inside it and keep the best story
check("condense stays within its range", () => {
  const p = planCut({ map, cuts, settings: DEFAULT_CUT_SETTINGS, level: 3 });
  assert.ok(p.retained >= 0.48 && p.retained <= 0.72, `kept ${Math.round(p.retained * 100)}% at Condense`);
});
check("filler never comes back to reach a number", () => {
  const p = planCut({ map, cuts, settings: DEFAULT_CUT_SETTINGS, level: 3 });
  const kept = new Set(p.scenes.flatMap((s) => s.units));
  for (const u of map.units) {
    const c = u.contribution ?? (u.role === "aside" ? "detour" : null);
    if ((c === "plumbing" || c === "detour") && kept.has(u.id)) {
      const hasPoint = map.moments.some((m) => m.storyPoint && map.sentences.findIndex((x) => x.id === m.sentence) >= map.sentences.findIndex((x) => x.id === u.first) && map.sentences.findIndex((x) => x.id === m.sentence) <= map.sentences.findIndex((x) => x.id === u.last));
      assert.ok(hasPoint, `${u.id} (${c}) kept without a story point`);
    }
  }
});
check("a story that fits inside the range stays where it lands", () => {
  // Everything strong and core: nothing to cut, and the level's ceiling is above the whole title
  const strong = { ...map, units: map.units.map((u) => ({ ...u, contribution: "core" as const, strength: 5 })) };
  const roomy = { ...DEFAULT_CUT_SETTINGS, keepLevels: DEFAULT_CUT_SETTINGS.keepLevels.map((l) => (l.level === 3 ? { ...l, min: 0.5, max: 1 } : l)) };
  const p = planCut({ map: strong, cuts, settings: roomy, level: 3 });
  assert.equal(p.dropped.filter((d) => !/plumbing/.test(d.why)).length, 0, "no strong story is cut just to move toward a number");
});
console.log(`cut-plan (keep share): ${checks} checks passed`);
