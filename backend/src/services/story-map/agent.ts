/**
 * The Story Map, as the IQ agent sees and uses it.
 *
 * The map and the full numbered script sit in the cached part of the agent's
 * prompt, so it holds the whole story while it cuts (the old loop read the
 * script in pieces and compacted it away). Segments can be built from story
 * units or sentence ranges; code turns those ids into exact times at clean
 * sentence edges, so the model never has to guess a cut point in seconds.
 */
import { fmt, fmtTimecode } from "../iq-agent/ledger";
import { renderScript } from "./build";
import { edgeQualityAfter, sentenceSpanTimes, type EdgeQuality, type Sentence } from "./sentences";
import type { StoryMap } from "./types";
import { cutInWindow, nearestCut } from "../shots/detect";

/** A raw edge within this of a camera cut snaps onto the cut. */
export const SNAP_TO_CUT_SEC = 0.5;

/** The camera cut in the silence after sentence `i` (before the next one), if any. */
export function cutAfterSentence(map: StoryMap, i: number, cuts: number[]): number | null {
  if (!cuts.length) return null;
  const s = map.sentences[i];
  const next = map.sentences[i + 1];
  // A cut a few frames into the next line still reads as a cut between lines
  return cutInWindow(cuts, s.end, (next ? next.start : map.duration) + 0.15, s.end + 0.05);
}

/** The camera cut in the silence before sentence `i`, if any. */
function cutBeforeSentence(map: StoryMap, i: number, cuts: number[]): number | null {
  if (!cuts.length) return null;
  if (i === 0) return cutInWindow(cuts, 0, map.sentences[0].start + 0.15, map.sentences[0].start);
  return cutAfterSentence(map, i - 1, cuts);
}

/** Snap a typed edge onto a camera cut when one is within SNAP_TO_CUT_SEC. */
export function snapToCut(cuts: number[], t: number): number | null {
  return cuts.length ? nearestCut(cuts, t, SNAP_TO_CUT_SEC) : null;
}

const yesNo = (b: boolean, label: string) => (b ? ` ${label}` : "");

/** How to use the map: lives with the map so a prompt override can't drop it. */
const MAP_GUIDE = `## Story Map

Before this session, the whole script was read once and split into story units: the places a good editor would cut this video. Every unit below lists its sentences (S-ids), its times, what happens, its role in the story, and two scores: standalone (does it play to someone who has seen nothing else) and strength (is it compelling). The complete numbered script follows the map, so you are always holding the whole story; read_transcript is only needed for word-level timings.

How to build a segment:
- A segment is one unit, or several consecutive units that make one complete beat. Prefer whole units: their edges were chosen where the situation changes.
- To trim inside a unit, use a sentence range. Open on a line a viewer can enter on (the unit's hook is a good default) and end where it lands (its payoff).
- In edit_segments, give units ("units": ["U4","U5"]) or sentences ("from_sentence": "S120", "to_sentence": "S164") instead of start/end. Code places the exact times at the sentence edges, with a breath of air.
- Edges are rated: "cut" (a camera cut in the silence between lines: the best edge there is), "clean" (a finished sentence with silence after it), "ok" or "tight". Cut and clean edges need no visual check; ok and tight ones still get a view_frames look before you finish. In the script, [cut] after a line marks a camera cut between it and the next line.
- A start or end you type in seconds snaps onto a camera cut within half a second, and then needs no check either.
- needsVisual units carry meaning the dialogue doesn't show: watch them before you use or drop them. Silences in the script ([no dialogue for 40s]) may be action worth keeping.
- spoiler units reveal twists or the ending. Leave them out of anything meant to make people want to watch.
- The map is a strong starting read, not a verdict. If the footage disagrees, trust the footage and say so.`;

function edgeLabel(q: EdgeQuality, onCut: boolean): string {
  return onCut ? "cut" : q;
}

export function renderStoryMapBlock(map: StoryMap, cuts: number[] = []): string {
  const sIndex = new Map(map.sentences.map((x) => [x.id, x.index]));
  const lines: string[] = [MAP_GUIDE, ""];
  if (map.logline) lines.push(`Logline: ${map.logline}`);
  lines.push(`Kind: ${map.kind}${map.tone ? `; tone: ${map.tone}` : ""}; speech covers ${Math.round(map.dialogueCoverage * 100)}% of the source.`);
  if (map.characters.length) {
    lines.push("", "Characters:");
    for (const c of map.characters) lines.push(`- ${c.name}: ${c.description}`);
  }
  if (map.storylines.length) {
    lines.push("", "Storylines:");
    for (const s of map.storylines) lines.push(`- ${s.id}: ${s.summary}`);
  }
  if (map.ending?.summary) lines.push("", `Ending (spoiler): ${map.ending.summary}${map.ending.sentence ? ` (${map.ending.sentence})` : ""}`);

  lines.push("", "Units (id | sentences | time | length | role | storyline | standalone/strength | edges in→out | title: summary):");
  for (const u of map.units) {
    const flags = `${yesNo(u.spoiler, "[spoiler]")}${yesNo(u.needsVisual, "[needs visual]")}`;
    const hookPayoff = [u.hook ? `hook ${u.hook}` : "", u.payoff ? `payoff ${u.payoff}` : ""].filter(Boolean).join(", ");
    lines.push(
      `${u.id} | ${u.first}–${u.last} | ${fmtTimecode(u.start)}–${fmtTimecode(u.end)} | ${fmt(u.end - u.start)} | ${u.role} | ${u.storyline ?? "-"} | ${u.standalone}/${u.strength} | ${edgeLabel(u.edgeIn, cutBeforeSentence(map, sIndex.get(u.first)!, cuts) !== null)}→${edgeLabel(u.edgeOut, cutAfterSentence(map, sIndex.get(u.last)!, cuts) !== null)} | ${u.title}: ${u.summary}${hookPayoff ? ` (${hookPayoff})` : ""}${u.who.length ? ` Who: ${u.who.join(", ")}.` : ""}${flags}${u.notes ? ` Note: ${u.notes}` : ""}`,
    );
  }
  if (map.moments.length) {
    lines.push("", "Moments worth knowing:");
    for (const m of map.moments) lines.push(`- ${m.sentence} (${fmtTimecode(m.time)}, ${m.kind}): ${m.why}`);
  }
  return lines.join("\n");
}

export function renderScriptBlock(map: StoryMap, cuts: number[] = []): string {
  const cutAfter = new Set<number>();
  if (cuts.length) map.sentences.forEach((_, i) => cutAfterSentence(map, i, cuts) !== null && cutAfter.add(i));
  const header = cuts.length
    ? "One sentence per line: id, start time, words; [cut] marks a camera cut between that line and the next."
    : "One sentence per line: id, start time, words.";
  return `## The complete script\n\n${header}\n\n${renderScript(map.sentences, cutAfter)}`;
}

/* ---- Ids → exact times ------------------------------------------------- */

export interface SpanRequest {
  units?: unknown;
  from_sentence?: unknown;
  to_sentence?: unknown;
}

export interface ResolvedSpan {
  start: number;
  end: number;
  /** Edges at a clean sentence break: they count as checked. */
  cleanStart: boolean;
  cleanEnd: boolean;
  label: string;
  /** Which edges the request named. A lone from_sentence moves only the start; a lone to_sentence only the end. */
  sets: { start: boolean; end: boolean };
}

export function hasSpanRequest(op: SpanRequest): boolean {
  return (Array.isArray(op.units) && op.units.length > 0) || op.from_sentence != null || op.to_sentence != null;
}

/** Turn units or a sentence range into times, or explain what's wrong. */
export function resolveSpan(map: StoryMap, op: SpanRequest, cuts: number[] = []): ResolvedSpan | { error: string } {
  const sentences = map.sentences;
  const sIndex = new Map(sentences.map((s) => [s.id, s.index]));
  let a: number;
  let b: number;
  let label: string;
  let sets = { start: true, end: true };

  if (Array.isArray(op.units) && op.units.length > 0) {
    const ids = op.units.map((u) => String(u).trim().toUpperCase());
    const units = ids.map((id) => map.units.find((u) => u.id === id));
    const missing = ids.filter((_, i) => !units[i]);
    if (missing.length) return { error: `No unit ${missing.join(", ")} in the Story Map` };
    const order = units.map((u) => map.units.indexOf(u!)).sort((x, y) => x - y);
    for (let i = 1; i < order.length; i++) {
      if (order[i] !== order[i - 1] + 1) {
        return { error: `Units ${ids.join(", ")} are not consecutive. One segment is one continuous stretch: make separate segments, or include the units between.` };
      }
    }
    a = sIndex.get(map.units[order[0]].first)!;
    b = sIndex.get(map.units[order[order.length - 1]].last)!;
    label = order.length === 1 ? map.units[order[0]].id : `${map.units[order[0]].id}–${map.units[order[order.length - 1]].id}`;
  } else {
    const from = op.from_sentence != null ? sIndex.get(String(op.from_sentence).trim().toUpperCase()) : undefined;
    const to = op.to_sentence != null ? sIndex.get(String(op.to_sentence).trim().toUpperCase()) : undefined;
    if (op.from_sentence != null && from === undefined) return { error: `No sentence ${String(op.from_sentence)} in the script` };
    if (op.to_sentence != null && to === undefined) return { error: `No sentence ${String(op.to_sentence)} in the script` };
    a = from ?? to!;
    b = to ?? from!;
    sets = { start: from !== undefined, end: to !== undefined };
    if (b < a) return { error: `to_sentence ${String(op.to_sentence)} comes before from_sentence ${String(op.from_sentence)}` };
    label = `${sentences[a].id}–${sentences[b].id}`;
  }

  const first = sentences[a];
  const last = sentences[b];
  const span = sentenceSpanTimes(first, last);
  const prev: Sentence | undefined = sentences[a - 1];
  // A camera cut in the silence is the edge: the picture changes with the story
  const cutIn = cutBeforeSentence(map, a, cuts);
  const cutOut = cutAfterSentence(map, b, cuts);
  return {
    start: cutIn ?? span.start,
    end: cutOut ?? span.end,
    cleanStart: cutIn !== null || !prev || edgeQualityAfter(prev) === "clean",
    cleanEnd: cutOut !== null || edgeQualityAfter(last) === "clean",
    label,
    sets,
  };
}
