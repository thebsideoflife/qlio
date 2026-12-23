/** Story Map: sentences from words, clean edges, and holding the model's map to the script. */
import assert from "node:assert/strict";
import { buildSentences, edgeQualityAfter, sentenceSpanTimes, type Word } from "../services/story-map/sentences";
import { capHighlights, normalizeStoryMap, renderScript, storylineId } from "../services/story-map/build";
import { applyStoryMapEdit } from "../services/story-map/edit";
import { renderScriptBlock, renderStoryMapBlock, resolveSpan, snapToCut } from "../services/story-map/agent";

let checks = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); checks++; } catch (err) { console.error(`FAIL: ${name}`); throw err; }
};

/** Words for a line spoken from `start`, 0.3 s per word. */
function say(start: number, line: string): Word[] {
  return line.split(" ").map((value, i) => ({ start: start + i * 0.3, end: start + i * 0.3 + 0.25, value }));
}

check("sentences end on punctuation, not on every pause", () => {
  const words = [...say(1, "Where were you last night?"), ...say(3, "Out."), ...say(3.8, "Out where, Tony?")];
  const s = buildSentences(words, 10);
  assert.deepEqual(s.map((x) => x.text), ["Where were you last night?", "Out.", "Out where, Tony?"]);
  assert.deepEqual(s.map((x) => x.id), ["S1", "S2", "S3"]);
  assert.ok(s.every((x) => x.complete));
  assert.equal(s[0].gapBefore, 1);
});
check("abbreviations don't end a sentence", () => {
  const s = buildSentences(say(0, "Ask Dr. Melfi about it."), 5);
  assert.equal(s.length, 1);
});
check("a long pause ends an unpunctuated sentence; it is marked incomplete", () => {
  const s = buildSentences([...say(0, "so anyway the thing is"), ...say(5, "We go tonight.")], 10);
  assert.equal(s.length, 2);
  assert.equal(s[0].complete, false);
  assert.equal(s[1].complete, true);
});
check("run-ons are split at the best internal pause", () => {
  const long = Array.from({ length: 90 }, (_, i) => ({ start: i * 0.3, end: i * 0.3 + 0.25, value: i === 44 ? "word," : "word" }));
  const s = buildSentences(long, 40);
  assert.ok(s.length >= 2);
  assert.ok(s.every((x) => x.end - x.start <= 20));
  assert.ok(s[0].text.endsWith("word,"), "split after the comma");
});
check("edge quality: a finished thought with air is clean, a rushed one is tight", () => {
  const s = buildSentences([...say(0, "That's it."), ...say(2, "Okay"), ...say(2.4, "fine.")], 5);
  assert.equal(edgeQualityAfter(s[0]), "clean");
  const tight = buildSentences([...say(0, "Fine."), ...say(0.3, "Go.")], 5);
  assert.equal(tight.length, 2);
  assert.equal(edgeQualityAfter(tight[0]), "tight");
});
check("span times leave air but never reach the neighbours", () => {
  const s = buildSentences([...say(1, "One."), ...say(1.5, "Two."), ...say(4, "Three.")], 6);
  const t = sentenceSpanTimes(s[1], s[1]);
  assert.ok(t.start > s[0].end && t.start <= s[1].start);
  assert.ok(t.end >= s[1].end && t.end < s[2].start);
});

/* ---- Holding the map to the script ---- */
const words = [
  ...say(0, "Where were you?"), ...say(2, "Out."), ...say(3, "Out where?"), // S1-S3 kitchen
  ...say(20, "The boat leaves at nine."), ...say(23, "Who's on it?"), // S4-S5 docks
  ...say(40, "I know what you did."), ...say(43, "Then say it."), ...say(46, "You killed him."), // S6-S8 confrontation
];
const sentences = buildSentences(words, 60);
const src = { assetId: "a1", title: "Pine Barrens", duration: 60, words };
const unit = (first: string, last: string, title: string, extra: Record<string, unknown> = {}) => ({
  first, last, title, summary: "", who: [], role: "rising", standalone: 4, strength: 3, spoiler: false, needsVisual: false, ...extra,
});

check("the script shows ids, times and long silences", () => {
  const script = renderScript(sentences);
  assert.ok(script.includes("S4 0:20 The boat leaves at nine."));
  assert.ok(script.includes("[no dialogue for 16s]"));
});
check("a clean map passes through, with times from the words", () => {
  const map = normalizeStoryMap(
    { units: [unit("S1", "S3", "Kitchen"), unit("S4", "S5", "Docks"), unit("S6", "S8", "Confrontation", { hook: "S6", payoff: "S8", spoiler: true })], moments: [{ sentence: "S8", kind: "reveal", why: "the accusation" }] },
    src, sentences, "m",
  );
  assert.deepEqual(map.repairs, []);
  assert.deepEqual(map.units.map((u) => [u.id, u.first, u.last]), [["U1", "S1", "S3"], ["U2", "S4", "S5"], ["U3", "S6", "S8"]]);
  assert.equal(map.units[2].hook, "S6");
  assert.equal(map.units[2].spoiler, true);
  assert.equal(map.moments[0].time, 46);
  // Units tile the timeline; the cut span sits inside the tile
  assert.equal(map.units[0].outerStart, 0);
  assert.equal(map.units[2].outerEnd, 60);
  for (let i = 1; i < map.units.length; i++) assert.equal(map.units[i].outerStart, map.units[i - 1].outerEnd);
  for (const u of map.units) assert.ok(u.start >= u.outerStart && u.end <= u.outerEnd);
  assert.equal(map.units[1].edgeIn, "clean");
});
check("overlaps, gaps, bad ids and stray hooks are repaired, and the repairs listed", () => {
  const map = normalizeStoryMap(
    {
      units: [
        unit("S2", "S4", "Late start, overlaps next", { hook: "S8" }),
        unit("S4", "S5", "Docks"),
        unit("S99", "S100", "Invented"),
        unit("S7", "S7", "Gap before me"),
      ],
    },
    src, sentences, "m",
  );
  assert.deepEqual(map.units.map((u) => [u.first, u.last]), [["S1", "S4"], ["S5", "S6"], ["S7", "S8"]]);
  assert.equal(map.units[0].hook, null, "a hook outside its unit is dropped");
  assert.ok(map.units.every((u) => u.repaired));
  assert.ok(map.repairs.length >= 4, map.repairs.join(" | "));
});
check("no usable units: the whole script becomes one", () => {
  const map = normalizeStoryMap({ units: [] }, src, sentences, "m");
  assert.equal(map.units.length, 1);
  assert.deepEqual([map.units[0].first, map.units[0].last], ["S1", "S8"]);
});

/* ---- The agent: ids become times ---- */
const agentMap = normalizeStoryMap(
  { logline: "A night that goes wrong.", units: [unit("S1", "S3", "Kitchen", { hook: "S1" }), unit("S4", "S5", "Docks"), unit("S6", "S8", "Confrontation", { spoiler: true, needsVisual: true })] },
  src, sentences, "m",
);
check("units become times at their sentence edges", () => {
  const span = resolveSpan(agentMap, { units: ["U2", "U3"] });
  assert.ok(!("error" in span));
  if ("error" in span) return;
  assert.equal(span.label, "U2–U3");
  assert.ok(span.start < 20 && span.start > 3.6, `start ${span.start}`);
  assert.ok(span.end > 46.9 && span.end < 60, `end ${span.end}`);
  assert.ok(span.cleanStart && span.cleanEnd);
});
check("a sentence range trims inside a unit; tight edges are not clean", () => {
  const span = resolveSpan(agentMap, { from_sentence: "s2", to_sentence: "S2" });
  if ("error" in span) throw new Error(span.error);
  assert.ok(span.start >= sentences[0].end && span.end <= sentences[2].start);
  // S1 ends at 1.15 and S2 starts at 2: 0.85 s of silence after a finished sentence: clean
  assert.equal(span.cleanStart, true);
});
check("bad ids and non-consecutive units are refused with a reason", () => {
  assert.ok("error" in resolveSpan(agentMap, { units: ["U1", "U3"] }));
  assert.ok("error" in resolveSpan(agentMap, { units: ["U9"] }));
  assert.ok("error" in resolveSpan(agentMap, { from_sentence: "S5", to_sentence: "S2" }));
  assert.ok("error" in resolveSpan(agentMap, { from_sentence: "S77" }));
});
check("the agent's map block lists units with flags", () => {
  const block = renderStoryMapBlock(agentMap);
  assert.ok(block.includes("U3 | S6–S8 |"));
  assert.ok(block.includes("[spoiler] [needs visual]"));
  assert.ok(block.includes("Logline: A night that goes wrong."));
});
check("a camera cut in the silence becomes the edge, and is clean", () => {
  // Docks (S4–S5) sit between silences at ~8–20 s and ~24–40 s; cuts in both
  const span = resolveSpan(agentMap, { units: ["U2"] }, [19.5, 30]);
  if ("error" in span) throw new Error(span.error);
  assert.equal(span.start, 19.5);
  assert.equal(span.end, 30);
  assert.ok(span.cleanStart && span.cleanEnd);
  // A cut mid-line is not an edge
  const mid = resolveSpan(agentMap, { units: ["U2"] }, [21]);
  if ("error" in mid) throw new Error(mid.error);
  assert.notEqual(mid.start, 21);
});
check("the script marks cuts between lines; units show cut edges", () => {
  assert.ok(renderScriptBlock(agentMap, [19.5]).includes("Out where? [cut]"));
  assert.ok(renderStoryMapBlock(agentMap, [19.5, 30]).includes("| cut→cut |"));
});
check("typed edges snap onto a cut within half a second", () => {
  assert.equal(snapToCut([10, 20], 20.4), 20);
  assert.equal(snapToCut([10, 20], 20.6), null);
  assert.equal(snapToCut([], 20), null);
});
check("producer corrections: merge, split, rename, all re-tiled and renumbered", () => {
  const merged = applyStoryMapEdit(agentMap, { action: "merge", unit: "U1" });
  if ("error" in merged) throw new Error(merged.error);
  assert.deepEqual(merged.units.map((u) => [u.id, u.first, u.last]), [["U1", "S1", "S5"], ["U2", "S6", "S8"]]);
  assert.ok(merged.editedAt);
  const split = applyStoryMapEdit(agentMap, { action: "split", unit: "U3", at: "S8" });
  if ("error" in split) throw new Error(split.error);
  assert.deepEqual(split.units.map((u) => [u.first, u.last]), [["S1", "S3"], ["S4", "S5"], ["S6", "S7"], ["S8", "S8"]]);
  assert.equal(split.units[3].title, "Confrontation (cont.)");
  const renamed = applyStoryMapEdit(agentMap, { action: "edit", unit: "U2", title: "The boat at nine" });
  if ("error" in renamed) throw new Error(renamed.error);
  assert.equal(renamed.units[1].title, "The boat at nine");
  assert.ok("error" in applyStoryMapEdit(agentMap, { action: "merge", unit: "U3" }), "nothing after the last unit");
  assert.ok("error" in applyStoryMapEdit(agentMap, { action: "split", unit: "U3", at: "S6" }), "can't split at the first sentence");
});
check("storyline ids are single letters, however the model writes them", () => {
  assert.equal(storylineId("A"), "A");
  assert.equal(storylineId("Storyline B"), "B");
  assert.equal(storylineId("c-story"), "C");
  assert.equal(storylineId("none"), null);
  assert.equal(storylineId(null), null);
});
check("acts and chapters snap to units, start at the opening and tile the source", () => {
  const map = normalizeStoryMap(
    {
      units: [unit("S1", "S3", "Kitchen"), unit("S4", "S5", "Docks"), unit("S6", "S8", "Confrontation", { feel: "dark" })],
      acts: [{ label: "Act 1", first: "S2" }, { label: "Act 2", first: "S5" }, { label: "Nonsense", first: "S99" }],
      chapters: [{ title: "The boat", summary: "Nine o'clock", first: "S4" }],
    },
    src, sentences, "m",
  );
  assert.deepEqual(map.acts.map((a) => [a.title, a.firstUnit, a.lastUnit]), [["Act 1", "U1", "U1"], ["Act 2", "U2", "U3"]]);
  assert.equal(map.acts[0].start, 0);
  assert.equal(map.acts[1].end, 60);
  assert.equal(map.chapters.length, 1, "a lone chapter reaches back to the opening");
  assert.deepEqual([map.chapters[0].firstUnit, map.chapters[0].lastUnit, map.chapters[0].summary], ["U1", "U3", "Nine o'clock"]);
  assert.equal(map.units[2].feel, "dark");
  assert.equal(map.units[0].feel, "low_key", "missing feel defaults to low_key");
  const merged = applyStoryMapEdit(map, { action: "merge", unit: "U1" });
  if ("error" in merged) throw new Error(merged.error);
  assert.deepEqual(merged.acts.map((a) => [a.title, a.firstUnit]), [["Act 1", "U1"]], "Act 2 started inside the merged unit, so it folds in");
});
check("every death is kept even past the highlight cap", () => {
  const many = Array.from({ length: 30 }, () => ({ sentence: "S1", kind: "quote", why: "line" }));
  const map = normalizeStoryMap({ units: [unit("S1", "S8", "All")], moments: [...many, { sentence: "S8", kind: "death", why: "he dies" }] }, src, sentences, "m");
  assert.equal(map.moments.filter((m) => m.kind === "death").length, 1);
  assert.equal(map.moments.filter((m) => m.kind !== "death").length, 24);
});
check("capped highlights are spread over the whole runtime, not just the start", () => {
  const early = Array.from({ length: 40 }, (_, i) => ({ kind: "quote", time: i * 10 })); // all in the first 400s
  const late = [3000, 5000, 6900].map((time) => ({ kind: "quote", time }));
  const death = { kind: "death", time: 100 };
  const kept = capHighlights([...early.slice(0, 10), death, ...early.slice(10), ...late], 7000, 24);
  assert.equal(kept.filter((m) => m.kind !== "death").length, 24);
  assert.ok(kept.includes(death), "deaths stay");
  for (const m of late) assert.ok(kept.includes(m), `late highlight at ${m.time}s survives`);
  assert.deepEqual(kept.map((m) => m.time), [...kept.map((m) => m.time)].sort((a, b) => a - b), "time order kept");
  const few = [{ kind: "quote", time: 1 }];
  assert.equal(capHighlights(few, 100, 24), few, "under the cap: untouched");
});
check("a lone to_sentence or from_sentence names only that edge", () => {
  const m = normalizeStoryMap({ units: [{ first: "S1", last: "S5", title: "All" }] }, src, sentences, "m");
  const end = resolveSpan(m, { to_sentence: "S3" });
  assert.ok(!("error" in end));
  if (!("error" in end)) assert.deepEqual(end.sets, { start: false, end: true });
  const both = resolveSpan(m, { from_sentence: "S2", to_sentence: "S3" });
  if (!("error" in both)) assert.deepEqual(both.sets, { start: true, end: true });
});
console.log(`story-map: ${checks} checks passed`);
