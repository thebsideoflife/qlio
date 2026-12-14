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

const yesNo = (b: boolean, label: string) => (b ? ` ${label}` : "");

/** How to use the map: lives with the map so a prompt override can't drop it. */
const MAP_GUIDE = `## Story Map

Before this session, the whole script was read once and split into story units: the places a good editor would cut this video. Every unit below lists its sentences (S-ids), its times, what happens, its role in the story, and two scores: standalone (does it play to someone who has seen nothing else) and strength (is it compelling). The complete numbered script follows the map, so you are always holding the whole story; read_transcript is only needed for word-level timings.

How to build a segment:
- A segment is one unit, or several consecutive units that make one complete beat. Prefer whole units: their edges were chosen where the situation changes.
- To trim inside a unit, use a sentence range. Open on a line a viewer can enter on (the unit's hook is a good default) and end where it lands (its payoff).
- In edit_segments, give units ("units": ["U4","U5"]) or sentences ("from_sentence": "S120", "to_sentence": "S164") instead of start/end. Code places the exact times at the sentence edges, with a breath of air.
- An edge marked clean (a finished sentence with silence after it) needs no visual check. An edge marked ok or tight, and any raw start/end you type, still gets checked with view_frames before you finish.
- needsVisual units carry meaning the dialogue doesn't show: watch them before you use or drop them. Silences in the script ([no dialogue for 40s]) may be action worth keeping.
- spoiler units reveal twists or the ending. Leave them out of anything meant to make people want to watch.
- The map is a strong starting read, not a verdict. If the footage disagrees, trust the footage and say so.`;

function edgeLabel(q: EdgeQuality): string {
  return q === "clean" ? "clean" : q === "ok" ? "ok" : "tight";
}

export function renderStoryMapBlock(map: StoryMap): string {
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
      `${u.id} | ${u.first}–${u.last} | ${fmtTimecode(u.start)}–${fmtTimecode(u.end)} | ${fmt(u.end - u.start)} | ${u.role} | ${u.storyline ?? "-"} | ${u.standalone}/${u.strength} | ${edgeLabel(u.edgeIn)}→${edgeLabel(u.edgeOut)} | ${u.title}: ${u.summary}${hookPayoff ? ` (${hookPayoff})` : ""}${u.who.length ? ` Who: ${u.who.join(", ")}.` : ""}${flags}${u.notes ? ` Note: ${u.notes}` : ""}`,
    );
  }
  if (map.moments.length) {
    lines.push("", "Moments worth knowing:");
    for (const m of map.moments) lines.push(`- ${m.sentence} (${fmtTimecode(m.time)}, ${m.kind}): ${m.why}`);
  }
  return lines.join("\n");
}

export function renderScriptBlock(map: StoryMap): string {
  return `## The complete script\n\nOne sentence per line: id, start time, words.\n\n${renderScript(map.sentences)}`;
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
}

export function hasSpanRequest(op: SpanRequest): boolean {
  return (Array.isArray(op.units) && op.units.length > 0) || op.from_sentence != null || op.to_sentence != null;
}

/** Turn units or a sentence range into times, or explain what's wrong. */
export function resolveSpan(map: StoryMap, op: SpanRequest): ResolvedSpan | { error: string } {
  const sentences = map.sentences;
  const sIndex = new Map(sentences.map((s) => [s.id, s.index]));
  let a: number;
  let b: number;
  let label: string;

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
    if (b < a) return { error: `to_sentence ${String(op.to_sentence)} comes before from_sentence ${String(op.from_sentence)}` };
    label = `${sentences[a].id}–${sentences[b].id}`;
  }

  const first = sentences[a];
  const last = sentences[b];
  const { start, end } = sentenceSpanTimes(first, last);
  const prev: Sentence | undefined = sentences[a - 1];
  return {
    start,
    end,
    cleanStart: !prev || edgeQualityAfter(prev) === "clean",
    cleanEnd: edgeQualityAfter(last) === "clean",
    label,
  };
}
