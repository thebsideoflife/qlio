/**
 * Build a Story Map: render the whole numbered script, have Claude read it
 * once and split it into story units, then hold the answer to the script in
 * code. The model only ever names sentence ids; every time comes from the
 * word timings, and units are repaired to cover the script in order.
 */
import { fmtTimecode } from "../iq-agent/ledger";
import { SPORELABS_SONNET_MODEL, sporelabsChatCompletions } from "../sporelabs";
import {
  STORY_DETAIL_SYSTEM,
  STORY_DETAIL_TOOL,
  STORY_MAP_PROMPT_VERSION,
  STORY_STRUCTURE_SYSTEM,
  STORY_STRUCTURE_TOOL,
} from "./prompts";
import {
  buildSentences,
  edgeQualityAfter,
  sentenceSpanTimes,
  type EdgeQuality,
  type Sentence,
  type Word,
} from "./sentences";
import { isVerbatim } from "./quotes";
import {
  MOMENT_KINDS,
  STORY_MAP_VERSION,
  UNIT_CONTRIBUTIONS,
  type UnitContribution,
  UNIT_FEELS,
  UNIT_ROLES,
  type MomentKind,
  type StoryMap,
  type StorySpan,
  type StoryUnit,
  type UnitFeel,
  type UnitRole,
} from "./types";

/** Model for the read. Overridable so a stronger model can be tried on dev. */
export const STORY_MAP_MODEL = process.env.SPORELABS_STORY_MODEL || SPORELABS_SONNET_MODEL;
/** Pass 1 writes boundaries and titles only; pass 2 details a few units per call. */
const STRUCTURE_MAX_TOKENS = 8_000;
const DETAIL_MAX_TOKENS = 6_000;
/** Units per detail call, and calls at once. */
const DETAIL_BATCH = 6;
const DETAIL_CONCURRENCY = 4;
/** Lines of context shown either side of a detail batch. */
const DETAIL_CONTEXT_SENTENCES = 6;
/** ~120k tokens of script; past this the source is read in parts (not yet). */
export const MAX_SCRIPT_CHARS = 420_000;
/** Highlights kept per map (deaths are always kept on top of these). */
const MAX_HIGHLIGHTS = 24;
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
export function renderScript(sentences: Sentence[], cutAfter?: Set<number>): string {
  const lines: string[] = [];
  for (const s of sentences) {
    if (s.gapBefore >= SHOW_SILENCE_SEC) lines.push(`   [no dialogue for ${Math.round(s.gapBefore)}s]`);
    lines.push(`${s.id} ${fmtTimecode(s.start)} ${s.text}${cutAfter?.has(s.index) ? " [cut]" : ""}`);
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
/** "A", from "A", "Storyline A" or "A-story"; null otherwise. */
export function storylineId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = /^\s*(?:storyline\s+|story\s+)?([A-Za-z])(?:\b|-)/i.exec(v);
  return m ? m[1].toUpperCase() : null;
}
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
      storyline: storylineId(u.storyline),
      role,
      standalone: score(u.standalone),
      strength: score(u.strength),
      hook: sentenceOrNull(u.hook, d.a, d.b),
      payoff: sentenceOrNull(u.payoff, d.a, d.b),
      spoiler: u.spoiler === true,
      needsVisual: u.needsVisual === true,
      feel: (UNIT_FEELS as readonly string[]).includes(String(u.feel)) ? (u.feel as UnitFeel) : "low_key",
      notes: strOrNull(u.notes, 300),
      contribution: (UNIT_CONTRIBUTIONS as readonly string[]).includes(String(u.contribution)) ? (u.contribution as UnitContribution) : null,
      endsOn: u.endsOn === "unresolved" || u.endsOn === "resolved" ? u.endsOn : null,
      endsWith: strOrNull(u.endsWith, 160),
      cutBefore: (Array.isArray(u.cutBefore) ? (u.cutBefore as Record<string, unknown>[]) : [])
        .map((c) => ({ sentence: sentenceOrNull(c?.sentence, d.a, d.b), why: str(c?.why, 160) }))
        .filter((c): c is { sentence: string; why: string } => c.sentence !== null && c.sentence !== sentences[d.a].id)
        .slice(0, 5),
      quotes: (Array.isArray(u.quotes) ? (u.quotes as Record<string, unknown>[]) : [])
        .map((q) => ({ sentence: sentenceOrNull(q?.sentence, d.a, d.b), text: str(q?.text, 120).replace(/^["“]|["”]$/g, "").trim() }))
        .filter((q): q is { sentence: string; text: string } => q.sentence !== null && !!q.text && isVerbatim(q.text, byId.get(q.sentence)!.text))
        .slice(0, 3),
      opener: u.opener === "strong" || u.opener === "weak" ? u.opener : null,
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
      const kind = (MOMENT_KINDS as readonly string[]).includes(String(m.kind)) ? (m.kind as MomentKind) : "quote";
      return { sentence: id, kind, why: str(m.why, 200), time: byId.get(id)!.start, ...(m.storyPoint === true ? { storyPoint: true } : {}) };
    })
    .filter((m): m is NonNullable<typeof m> => m !== null)
    .sort((x, y) => x.time - y.time);
  const keptMoments = capHighlights(moments, src.duration);

  const ending = raw.ending && typeof raw.ending === "object" ? (raw.ending as Record<string, unknown>) : null;
  const kl = raw.keepLevel && typeof raw.keepLevel === "object" ? (raw.keepLevel as Record<string, unknown>) : null;
  const keepLevel = kl && Number.isInteger(kl.level) && (kl.level as number) >= 1 && (kl.level as number) <= 5 ? { level: kl.level as number, why: str(kl.why, 300) } : null;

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
    acts: spansFrom(raw.acts, "label", units, sentences),
    chapters: spansFrom(raw.chapters, "title", units, sentences),
    moments: keptMoments,
    keepLevel,
    units,
    sentences,
    dialogueCoverage: dialogueCoverageOf(sentences, src.duration),
    repairs,
  };
}

/**
 * Every death is kept. Other highlights are capped at MAX_HIGHLIGHTS, spread
 * over the whole runtime: the source is cut into equal slices and highlights
 * are taken round-robin, one per slice per round, so a long film keeps its
 * later moments instead of only its first act. Output is in time order.
 */
export function capHighlights<M extends { kind: string; time: number }>(moments: M[], duration: number, max = MAX_HIGHLIGHTS): M[] {
  const always = (m: M) => m.kind === "death" || (m as { storyPoint?: boolean }).storyPoint === true;
  const others = moments.filter((m) => !always(m));
  if (others.length <= max) return moments;
  const slices = Math.min(max, others.length);
  const span = Math.max(duration, others[others.length - 1].time + 1e-6);
  const buckets: M[][] = Array.from({ length: slices }, () => []);
  for (const m of others) buckets[Math.min(slices - 1, Math.floor((m.time / span) * slices))].push(m);
  const keep = new Set<M>();
  for (let round = 0; keep.size < max; round++) {
    let added = false;
    for (const b of buckets) {
      if (round < b.length && keep.size < max) {
        keep.add(b[round]);
        added = true;
      }
    }
    if (!added) break;
  }
  return moments.filter((m) => always(m) || keep.has(m));
}

/**
 * Acts and chapters, held to the units: each starts at the unit holding its
 * first sentence, the first starts at the beginning, and they tile the source.
 */
export function spansFrom(raw: unknown, titleKey: "label" | "title", units: StoryUnit[], sentences: Sentence[]): StorySpan[] {
  if (!Array.isArray(raw) || units.length === 0) return [];
  const sIndex = new Map(sentences.map((s) => [s.id, s.index]));
  const unitAt = (sentenceIdx: number) =>
    units.findIndex((u) => sIndex.get(u.first)! <= sentenceIdx && sentenceIdx <= sIndex.get(u.last)!);
  const starts = new Map<number, { title: string; summary: string | null }>();
  for (const item of raw as Record<string, unknown>[]) {
    const si = typeof item?.first === "string" ? sIndex.get(item.first.trim().toUpperCase()) : undefined;
    const title = str(item?.[titleKey], 60);
    if (si === undefined || !title) continue;
    const k = unitAt(si);
    if (k >= 0 && !starts.has(k)) starts.set(k, { title, summary: strOrNull(item.summary, 300) });
  }
  const order = [...starts.keys()].sort((a, b) => a - b);
  if (order.length === 0) return [];
  if (order[0] !== 0) {
    // The first span reaches back to the opening
    starts.set(0, starts.get(order[0])!);
    starts.delete(order[0]);
    order[0] = 0;
  }
  return order.map((k, i) => {
    const endK = (order[i + 1] ?? units.length) - 1;
    const meta = starts.get(k)!;
    return {
      title: meta.title,
      summary: meta.summary,
      firstUnit: units[k].id,
      lastUnit: units[endK].id,
      start: units[k].outerStart,
      end: units[endK].outerEnd,
    };
  });
}

/* ---- The read ----------------------------------------------------------- */

export class StoryMapError extends Error {}

type Tool = { name: string; description: string; input_schema: Record<string, unknown> };

/** One forced tool call; returns its parsed input. */
export async function callTool(system: string, user: string, tool: Tool, maxTokens: number, timeoutMs: number) {
  const result = await sporelabsChatCompletions({
    model: STORY_MAP_MODEL,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    tools: [{ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.input_schema } }],
    toolChoice: { type: "function", function: { name: tool.name } },
    maxTokens,
    temperature: 0,
    timeoutMs,
    attempts: 2,
  });
  const call = result.toolCalls.find((c) => c.function.name === tool.name);
  if (!call) throw new StoryMapError(`The model did not answer with ${tool.name} (finish: ${result.finishReason})`);
  try {
    return { input: JSON.parse(call.function.arguments) as Record<string, unknown>, usage: result.usage };
  } catch {
    throw new StoryMapError(result.finishReason === "length" ? `${tool.name} was cut off: the model ran out of output room` : `${tool.name} was not valid JSON`);
  }
}

/** The big picture, for each detail call. */
function renderBigPicture(structure: Record<string, unknown>): string {
  const lines: string[] = [];
  if (typeof structure.logline === "string") lines.push(`Logline: ${structure.logline}`);
  if (typeof structure.kind === "string") lines.push(`Kind: ${structure.kind}${typeof structure.tone === "string" ? `; tone: ${structure.tone}` : ""}`);
  for (const c of Array.isArray(structure.characters) ? (structure.characters as Record<string, unknown>[]) : []) {
    lines.push(`Character: ${String(c.name)}: ${String(c.description ?? "")}`);
  }
  for (const st of Array.isArray(structure.storylines) ? (structure.storylines as Record<string, unknown>[]) : []) {
    lines.push(`Storyline ${String(st.id)}: ${String(st.summary ?? "")}`);
  }
  const ending = structure.ending as Record<string, unknown> | null | undefined;
  if (ending && typeof ending.summary === "string") lines.push(`Ending: ${ending.summary}`);
  return lines.join("\n");
}

/** The script of a run of units, each marked, with a little context either side. */
function renderBatchScript(sentences: Sentence[], units: StoryUnit[]): string {
  const a = sentences.findIndex((x) => x.id === units[0].first);
  const b = sentences.findIndex((x) => x.id === units[units.length - 1].last);
  const lines: string[] = [];
  const before = sentences.slice(Math.max(0, a - DETAIL_CONTEXT_SENTENCES), a);
  if (before.length) lines.push("(context before, not part of these units)", ...before.map((x) => `${x.id} ${fmtTimecode(x.start)} ${x.text}`), "");
  for (const u of units) {
    lines.push(`=== ${u.id}: ${u.title} (${u.first}–${u.last}) ===`);
    const ua = sentences.findIndex((x) => x.id === u.first);
    const ub = sentences.findIndex((x) => x.id === u.last);
    for (const x of sentences.slice(ua, ub + 1)) {
      if (x.gapBefore >= SHOW_SILENCE_SEC) lines.push(`   [no dialogue for ${Math.round(x.gapBefore)}s]`);
      lines.push(`${x.id} ${fmtTimecode(x.start)} ${x.text}`);
    }
    lines.push("");
  }
  const after = sentences.slice(b + 1, b + 1 + DETAIL_CONTEXT_SENTENCES);
  if (after.length) lines.push("(context after, not part of these units)", ...after.map((x) => `${x.id} ${fmtTimecode(x.start)} ${x.text}`));
  return lines.join("\n");
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/**
 * Two passes, so every answer stays short (one long answer timed out at the
 * gateway): the whole script for the boundaries and the big picture, then the
 * details of a few units per call, several calls at once.
 */
export async function buildStoryMap(src: StoryMapSource): Promise<StoryMap> {
  const sentences = buildSentences(src.words, src.duration);
  if (sentences.length === 0) throw new StoryMapError("This video has no dialogue to read");
  const script = renderScript(sentences);
  if (script.length > MAX_SCRIPT_CHARS) {
    throw new StoryMapError(`The script is too long to read in one pass (${Math.round(script.length / 1000)}k characters)`);
  }
  const coverage = dialogueCoverageOf(sentences, src.duration);
  const facts = renderFacts(src, sentences, coverage);

  // Pass 1: boundaries and the big picture
  const structure = await callTool(
    STORY_STRUCTURE_SYSTEM,
    `${facts}\n\n## The script\n\n${script}`,
    STORY_STRUCTURE_TOOL,
    STRUCTURE_MAX_TOKENS,
    280_000,
  );
  const tiled = normalizeStoryMap(structure.input, src, sentences, STORY_MAP_MODEL);

  // Pass 2: details, a few units per call
  const batches: StoryUnit[][] = [];
  for (let i = 0; i < tiled.units.length; i += DETAIL_BATCH) batches.push(tiled.units.slice(i, i + DETAIL_BATCH));
  const bigPicture = renderBigPicture(structure.input);
  const details = await mapLimit(batches, DETAIL_CONCURRENCY, async (batch) => {
    // One retry: a lost batch leaves its units with no storyline, contribution or breaks
    for (let attempt = 1; ; attempt++) try {
      const res = await callTool(
        STORY_DETAIL_SYSTEM,
        `${facts}\n\n## The whole video\n\n${bigPicture}\n\n## The units to detail: ${batch.map((u) => u.id).join(", ")}\n\n${renderBatchScript(sentences, batch)}`,
        STORY_DETAIL_TOOL,
        DETAIL_MAX_TOKENS,
        200_000,
      );
      return { ok: true as const, input: res.input, usage: res.usage };
    } catch (err) {
      console.warn(`[StoryMap] details for ${batch[0].id}–${batch[batch.length - 1].id} failed (attempt ${attempt}):`, err);
      if (attempt < 2) continue;
      return { ok: false as const, ids: batch.map((u) => u.id) };
    }
  });

  // Merge: the tiled boundaries, with each unit's details
  const byId = new Map<string, Record<string, unknown>>();
  const moments: unknown[] = [];
  const missing: string[] = [];
  for (const d of details) {
    if (!d.ok) {
      missing.push(...d.ids);
      continue;
    }
    for (const u of Array.isArray(d.input.units) ? (d.input.units as Record<string, unknown>[]) : []) {
      if (typeof u?.id === "string") byId.set(u.id.trim().toUpperCase(), u);
    }
    if (Array.isArray(d.input.moments)) moments.push(...d.input.moments);
  }
  const merged = {
    ...structure.input,
    moments,
    units: tiled.units.map((u) => ({ ...(byId.get(u.id) ?? {}), first: u.first, last: u.last, title: u.title })),
  };
  const map = normalizeStoryMap(merged, src, sentences, STORY_MAP_MODEL);
  map.repairs = [...tiled.repairs, ...map.repairs];
  const undetailed = tiled.units.filter((u) => !byId.has(u.id)).map((u) => u.id);
  if (undetailed.length) map.repairs.push(`No details for ${undetailed.join(", ")}${missing.length ? " (a detail call failed)" : ""}; scores default to 3`);
  console.log(
    `[StoryMap] ${src.assetId}: ${sentences.length} sentences → ${map.units.length} units in ${batches.length + 1} calls; ` +
      `structure ${structure.usage.promptTokens} in / ${structure.usage.completionTokens} out; repairs: ${map.repairs.length}`,
  );
  return map;
}
