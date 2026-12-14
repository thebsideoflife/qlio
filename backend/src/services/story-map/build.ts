/**
 * Build a Story Map: render the whole numbered script, have Claude read it
 * once and split it into story units, then hold the answer to the script in
 * code. The model only ever names sentence ids; every time comes from the
 * word timings, and units are repaired to cover the script in order.
 */
import { fmtTimecode } from "../iq-agent/ledger";
import { SPORELABS_SONNET_MODEL, sporelabsChatCompletions } from "../sporelabs";
import { STORY_MAP_PROMPT_VERSION, STORY_MAP_SYSTEM, STORY_MAP_TOOL } from "./prompts";
import {
  buildSentences,
  edgeQualityAfter,
  sentenceSpanTimes,
  type EdgeQuality,
  type Sentence,
  type Word,
} from "./sentences";
import { STORY_MAP_VERSION, UNIT_ROLES, type MomentKind, type StoryMap, type StoryUnit, type UnitRole } from "./types";

/** Model for the read. Overridable so a stronger model can be tried on dev. */
export const STORY_MAP_MODEL = process.env.SPORELABS_STORY_MODEL || SPORELABS_SONNET_MODEL;
/** A long film's map is ~10k tokens of output; leave room. */
const MAX_OUTPUT_TOKENS = 20_000;
/** ~120k tokens of script; past this the source is read in parts (not yet). */
export const MAX_SCRIPT_CHARS = 420_000;
/** A silence this long is shown in the script: the story may move without words. */
const SHOW_SILENCE_SEC = 4;

export interface StoryMapSource {
  assetId: string;
  title: string;
  duration: number;
  category?: string | null;
  showInfo?: Record<string, unknown> | null;
  words: Word[];
}

/** The numbered script Claude reads: one sentence per line, with silences marked. */
export function renderScript(sentences: Sentence[]): string {
  const lines: string[] = [];
  for (const s of sentences) {
    if (s.gapBefore >= SHOW_SILENCE_SEC) lines.push(`   [no dialogue for ${Math.round(s.gapBefore)}s]`);
    lines.push(`${s.id} ${fmtTimecode(s.start)} ${s.text}`);
  }
  const last = sentences[sentences.length - 1];
  if (last && last.gapAfter >= SHOW_SILENCE_SEC) lines.push(`   [no dialogue for ${Math.round(last.gapAfter)}s, to the end]`);
  return lines.join("\n");
}

function renderFacts(src: StoryMapSource, sentences: Sentence[], dialogueCoverage: number): string {
  const show = src.showInfo && Object.keys(src.showInfo).length ? JSON.stringify(src.showInfo) : null;
  return [
    `Title: ${src.title}`,
    show ? `Show info from the producer: ${show}` : null,
    src.category ? `Type: ${src.category}` : null,
    `Duration: ${fmtTimecode(src.duration)}; ${sentences.length} sentences; speech covers ${Math.round(dialogueCoverage * 100)}% of it.`,
    dialogueCoverage < 0.25
      ? "Speech covers little of this video, so much of the story is visual. Mark units whose meaning lives on screen with needsVisual."
      : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export function dialogueCoverageOf(sentences: Sentence[], duration: number): number {
  if (!(duration > 0)) return 0;
  const spoken = sentences.reduce((sum, s) => sum + (s.end - s.start), 0);
  return Math.min(1, spoken / duration);
}

/* ---- Holding the answer to the script ---------------------------------- */

const str = (v: unknown, max = 400): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const strOrNull = (v: unknown, max = 400): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const score = (v: unknown): number => Math.min(5, Math.max(1, Math.round(Number(v) || 3)));

/**
 * Turn the model's raw map into a valid one: units in order, covering every
 * sentence exactly once, ids that exist, times from the words. Everything
 * code had to change is listed in `repairs`.
 */
export function normalizeStoryMap(raw: Record<string, unknown>, src: StoryMapSource, sentences: Sentence[], model: string): StoryMap {
  const repairs: string[] = [];
  const byId = new Map(sentences.map((s) => [s.id, s]));
  const idx = (id: unknown): number | null => {
    const s = typeof id === "string" ? byId.get(id.trim().toUpperCase()) : undefined;
    return s ? s.index : null;
  };
  const sentenceOrNull = (id: unknown, lo = 0, hi = sentences.length - 1): string | null => {
    const i = idx(id);
    return i !== null && i >= lo && i <= hi ? sentences[i].id : null;
  };

  // 1. Valid units, sorted by their first sentence
  type Draft = { a: number; b: number; raw: Record<string, unknown> };
  const drafts: Draft[] = [];
  for (const u of Array.isArray(raw.units) ? (raw.units as Record<string, unknown>[]) : []) {
    let a = idx(u?.first);
    let b = idx(u?.last);
    if (a === null && b === null) {
      repairs.push(`Dropped "${str(u?.title, 60)}": its sentence ids don't exist`);
      continue;
    }
    a ??= b!;
    b ??= a;
    if (b < a) [a, b] = [b, a];
    drafts.push({ a, b, raw: u });
  }
  drafts.sort((x, y) => x.a - y.a || y.b - x.b);

  // 2. Tile the script: no overlaps, no gaps, from the first sentence to the last
  const tiled: Draft[] = [];
  for (const d of drafts) {
    const prev = tiled[tiled.length - 1];
    let a = d.a;
    if (prev && a <= prev.b) {
      if (d.b <= prev.b) {
        repairs.push(`Dropped "${str(d.raw.title, 60)}": it sat inside "${str(prev.raw.title, 60)}"`);
        continue;
      }
      repairs.push(`"${str(d.raw.title, 60)}" overlapped the unit before it; it now starts at ${sentences[prev.b + 1].id}`);
      a = prev.b + 1;
    } else if (prev && a > prev.b + 1) {
      repairs.push(`Sentences ${sentences[prev.b + 1].id}–${sentences[a - 1].id} were in no unit; added to "${str(prev.raw.title, 60)}"`);
      prev.b = a - 1;
    }
    tiled.push({ a, b: d.b, raw: d.raw });
  }
  if (sentences.length > 0) {
    if (tiled.length === 0) {
      repairs.push("The model returned no usable units; the whole script is one unit");
      tiled.push({ a: 0, b: sentences.length - 1, raw: { title: src.title, summary: "", role: "setup" } });
    }
    if (tiled[0].a > 0) {
      repairs.push(`Opening sentences before ${sentences[tiled[0].a].id} joined the first unit`);
      tiled[0].a = 0;
    }
    const last = tiled[tiled.length - 1];
    if (last.b < sentences.length - 1) {
      repairs.push(`Closing sentences after ${sentences[last.b].id} joined the last unit`);
      last.b = sentences.length - 1;
    }
  }

  // 3. Times from the words; units tile the timeline through the silences
  const units: StoryUnit[] = tiled.map((d, i) => {
    const first = sentences[d.a];
    const last = sentences[d.b];
    const { start, end } = sentenceSpanTimes(first, last);
    const prevLast = i > 0 ? sentences[tiled[i - 1].b] : null;
    const nextFirst = i < tiled.length - 1 ? sentences[tiled[i + 1].a] : null;
    const outerStart = prevLast ? (prevLast.end + first.start) / 2 : 0;
    const outerEnd = nextFirst ? (last.end + nextFirst.start) / 2 : src.duration;
    const u = d.raw;
    const role = (UNIT_ROLES as string[]).includes(String(u.role)) ? (u.role as UnitRole) : "rising";
    const edgeIn: EdgeQuality = prevLast ? edgeQualityAfter(prevLast) : "clean";
    return {
      id: `U${i + 1}`,
      first: first.id,
      last: last.id,
      title: str(u.title, 80) || `Unit ${i + 1}`,
      summary: str(u.summary, 600),
      who: Array.isArray(u.who) ? (u.who as unknown[]).map((w) => str(w, 60)).filter(Boolean).slice(0, 12) : [],
      where: strOrNull(u.where, 80),
      storyline: strOrNull(u.storyline, 8),
      role,
      standalone: score(u.standalone),
      strength: score(u.strength),
      hook: sentenceOrNull(u.hook, d.a, d.b),
      payoff: sentenceOrNull(u.payoff, d.a, d.b),
      spoiler: u.spoiler === true,
      needsVisual: u.needsVisual === true,
      notes: strOrNull(u.notes, 300),
      start: i === 0 ? Math.min(start, first.start) : start,
      end,
      outerStart: Math.max(0, outerStart),
      outerEnd: Math.max(outerStart, outerEnd),
      edgeIn,
      edgeOut: nextFirst ? edgeQualityAfter(last) : "clean",
      ...(d.a !== idx(u.first) || d.b !== idx(u.last) ? { repaired: true } : {}),
    };
  });

  const moments = (Array.isArray(raw.moments) ? (raw.moments as Record<string, unknown>[]) : [])
    .map((m) => {
      const id = sentenceOrNull(m?.sentence);
      if (!id) return null;
      const kind = ["hook", "quote", "reveal", "laugh", "cliffhanger", "emotional"].includes(String(m.kind)) ? (m.kind as MomentKind) : "quote";
      return { sentence: id, kind, why: str(m.why, 200), time: byId.get(id)!.start };
    })
    .filter((m): m is NonNullable<typeof m> => m !== null)
    .slice(0, 40);

  const ending = raw.ending && typeof raw.ending === "object" ? (raw.ending as Record<string, unknown>) : null;

  return {
    version: STORY_MAP_VERSION,
    assetId: src.assetId,
    createdAt: new Date().toISOString(),
    model: `${model} · ${STORY_MAP_PROMPT_VERSION}`,
    duration: src.duration,
    logline: str(raw.logline, 300),
    kind: str(raw.kind, 30) || "other",
    tone: str(raw.tone, 80),
    characters: (Array.isArray(raw.characters) ? (raw.characters as Record<string, unknown>[]) : [])
      .map((c) => ({ name: str(c?.name, 60), description: str(c?.description, 200), firstSentence: sentenceOrNull(c?.firstSentence) }))
      .filter((c) => c.name)
      .slice(0, 40),
    storylines: (Array.isArray(raw.storylines) ? (raw.storylines as Record<string, unknown>[]) : [])
      .map((s) => ({ id: str(s?.id, 8), summary: str(s?.summary, 300) }))
      .filter((s) => s.id)
      .slice(0, 6),
    ending: ending ? { summary: str(ending.summary, 400), sentence: sentenceOrNull(ending.sentence) } : null,
    moments,
    units,
    sentences,
    dialogueCoverage: dialogueCoverageOf(sentences, src.duration),
    repairs,
  };
}

/* ---- The read ----------------------------------------------------------- */

export class StoryMapError extends Error {}

export async function buildStoryMap(src: StoryMapSource, opts: { timeoutMs?: number } = {}): Promise<StoryMap> {
  const sentences = buildSentences(src.words, src.duration);
  if (sentences.length === 0) throw new StoryMapError("This video has no dialogue to read");
  const script = renderScript(sentences);
  if (script.length > MAX_SCRIPT_CHARS) {
    throw new StoryMapError(`The script is too long to read in one pass (${Math.round(script.length / 1000)}k characters)`);
  }
  const coverage = dialogueCoverageOf(sentences, src.duration);
  const user = `${renderFacts(src, sentences, coverage)}\n\n## The script\n\n${script}`;

  const result = await sporelabsChatCompletions({
    model: STORY_MAP_MODEL,
    messages: [
      { role: "system", content: STORY_MAP_SYSTEM },
      { role: "user", content: user },
    ],
    tools: [
      {
        type: "function",
        function: { name: STORY_MAP_TOOL.name, description: STORY_MAP_TOOL.description, parameters: STORY_MAP_TOOL.input_schema },
      },
    ],
    toolChoice: { type: "function", function: { name: STORY_MAP_TOOL.name } },
    maxTokens: MAX_OUTPUT_TOKENS,
    temperature: 0,
    timeoutMs: opts.timeoutMs ?? 600_000,
    attempts: 2,
  });

  const call = result.toolCalls.find((c) => c.function.name === STORY_MAP_TOOL.name);
  if (!call) throw new StoryMapError(`The model did not return a map (finish: ${result.finishReason})`);
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(call.function.arguments) as Record<string, unknown>;
  } catch {
    throw new StoryMapError(
      result.finishReason === "length" ? "The map was cut off: the model ran out of output room" : "The model's map was not valid JSON",
    );
  }
  const map = normalizeStoryMap(raw, src, sentences, STORY_MAP_MODEL);
  console.log(
    `[StoryMap] ${src.assetId}: ${sentences.length} sentences → ${map.units.length} units; ` +
      `${result.usage.promptTokens} in / ${result.usage.completionTokens} out; repairs: ${map.repairs.length}`,
  );
  return map;
}
