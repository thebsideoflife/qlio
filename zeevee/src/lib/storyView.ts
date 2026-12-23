/**
 * The numbers behind the Story view, kept out of the component so they can be
 * tested: pulse curves on a common grid, character lanes, what the current cut
 * covers, and turning a dragged range into a well-formed segment.
 */
import type { CastMember, StoryMap, StoryUnit } from "@/services/api";

export interface Curve {
  /** One value per bin, 0–1. */
  values: number[];
  binSec: number;
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))));
  return sorted[i];
}

/** Scale to 0–1 between the 5th and 95th percentile, so outliers don't flatten it. */
function normalize(raw: number[]): number[] {
  const finite = raw.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const lo = percentile(finite, 0.05);
  const hi = percentile(finite, 0.95);
  const span = hi - lo || 1;
  return raw.map((v) => (Number.isFinite(v) ? clamp01((v - lo) / span) : 0));
}

/** Light smoothing: average with neighbours. */
function smooth(values: number[], radius: number): number[] {
  if (radius <= 0) return values;
  return values.map((_, i) => {
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(values.length - 1, i + radius); j++) {
      sum += values[j];
      n++;
    }
    return sum / n;
  });
}

export function binsFor(duration: number, bins = 240): number {
  return duration > 0 ? duration / bins : 1;
}

/** Loudness (dB per second) averaged per bin. Silence stays low. */
export function loudnessCurve(loudness: number[], duration: number, bins = 240): Curve | null {
  if (!loudness.length || !(duration > 0)) return null;
  const binSec = binsFor(duration, bins);
  const raw = Array.from({ length: bins }, (_, b) => {
    const from = Math.floor(b * binSec);
    const to = Math.max(from + 1, Math.floor((b + 1) * binSec));
    const slice = loudness.slice(from, to).filter((v) => v > -89);
    return slice.length ? slice.reduce((a, v) => a + v, 0) / slice.length : -90;
  });
  return { values: smooth(normalize(raw), 1), binSec };
}

/** Camera cuts per minute around each bin: visual pace. */
export function cutPaceCurve(cuts: number[], duration: number, bins = 240): Curve | null {
  if (!cuts.length || !(duration > 0)) return null;
  const binSec = binsFor(duration, bins);
  const window = Math.max(60, binSec * 3);
  const raw = Array.from({ length: bins }, (_, b) => {
    const mid = (b + 0.5) * binSec;
    const n = cuts.filter((c) => Math.abs(c - mid) <= window / 2).length;
    return (n / window) * 60;
  });
  return { values: normalize(raw), binSec };
}

/** Words spoken per minute around each bin. */
export function speechCurve(map: StoryMap, bins = 240): Curve | null {
  if (!map.sentences.length || !(map.duration > 0)) return null;
  const binSec = binsFor(map.duration, bins);
  const words = new Array(bins).fill(0);
  for (const s of map.sentences) {
    const b = Math.min(bins - 1, Math.floor(((s.start + s.end) / 2) / binSec));
    words[b] += s.text.split(/\s+/).length;
  }
  return { values: smooth(normalize(words.map((w) => (w / binSec) * 60)), 2), binSec };
}

/* ---- Characters ---------------------------------------------------------- */

export interface CharacterLane {
  name: string;
  description: string;
  /** Units the character is in, as time spans. */
  spans: Array<{ start: number; end: number; unit: string }>;
  /** Times their name is spoken. */
  mentions: number[];
  /** Share of the runtime they are in (0–1). */
  presence: number;
  /** The character index, 0–100: importance, screen time and fame blended. */
  index: number;
  /** Its inputs, each 0–100 (fame null when we don't know who plays them). */
  importance: number;
  screen: number;
  fame: number | null;
  performer: string | null;
  views: number | null;
}

/** How the character index is blended. Without a known performer, fame's share goes to the other two. */
export const CHARACTER_INDEX_WEIGHTS = { importance: 0.4, screen: 0.35, fame: 0.25 } as const;

const CONTRIBUTION_WEIGHT: Record<string, number> = { core: 1, supporting: 0.6, connective: 0.3, detour: 0.2, plumbing: 0 };

const STOP = new Set(["the", "mr", "mrs", "ms", "dr", "miss", "uncle", "aunt", "agent", "detective", "officer"]);

/** The words that identify a character: their name and its distinctive parts. */
export function nameKeys(name: string): string[] {
  const clean = name.replace(/\(.*?\)/g, " ").replace(/["“”]/g, " ").trim();
  const parts = clean.split(/[\s/,]+/).map((p) => p.replace(/[^\p{L}'-]/gu, "")).filter((p) => p.length > 1 && !STOP.has(p.toLowerCase()));
  return [...new Set([clean, ...parts].filter(Boolean).map((k) => k.toLowerCase()))];
}

function mentionsKey(text: string, key: string): boolean {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}])${escaped}($|[^\\p{L}])`, "iu").test(text);
}

/** The characters with the most screen presence, with where they appear and are named. */
/**
 * One lane per character, ranked by the character index:
 * - importance: how much of the story that matters they carry (units weighted
 *   by what they contribute, core most) and the share of story points they're in
 * - screen time: share of the runtime they're in
 * - fame: the performer's fame index (Wikipedia views, runbook scale)
 * Importance and screen time are rescaled so the top character is 100.
 */
export function characterLanes(map: StoryMap, limit = 8, cast?: CastMember[] | null): CharacterLane[] {
  const sentenceIdx = new Map(map.sentences.map((s, i) => [s.id, i]));
  const unitOfSentence = (id: string) => {
    const i = sentenceIdx.get(id);
    if (i === undefined) return undefined;
    return map.units.find((u) => (sentenceIdx.get(u.first) ?? 0) <= i && i <= (sentenceIdx.get(u.last) ?? -1));
  };
  const storyPointUnits = map.moments.filter((m) => m.storyPoint).map((m) => unitOfSentence(m.sentence)?.id).filter(Boolean) as string[];
  const weightOf = (u: StoryUnit) => CONTRIBUTION_WEIGHT[u.contribution ?? ""] ?? 0.6;
  const totalWeighted = map.units.reduce((s, u) => s + (u.outerEnd - u.outerStart) * weightOf(u), 0) || 1;

  const raw = map.characters.map((c) => {
    const keys = nameKeys(c.name);
    const inUnit = (u: StoryUnit) => u.who.some((w) => keys.some((k) => mentionsKey(w, k) || w.toLowerCase() === k));
    const units = map.units.filter(inUnit);
    const spans = units.map((u) => ({ start: u.outerStart, end: u.outerEnd, unit: u.id }));
    const mentions = map.sentences.filter((s) => keys.some((k) => mentionsKey(s.text, k))).map((s) => s.start);
    const time = spans.reduce((sum, s) => sum + (s.end - s.start), 0);
    const weighted = units.reduce((s, u) => s + (u.outerEnd - u.outerStart) * weightOf(u), 0) / totalWeighted;
    const inIds = new Set(units.map((u) => u.id));
    const points = storyPointUnits.length ? storyPointUnits.filter((id) => inIds.has(id)).length / storyPointUnits.length : null;
    const member = cast?.find((m) => m.character === c.name);
    return {
      name: c.name,
      description: c.description,
      spans,
      mentions,
      presence: map.duration > 0 ? time / map.duration : 0,
      importanceRaw: points === null ? weighted : 0.5 * weighted + 0.5 * points,
      fame: member?.fame ?? null,
      performer: member?.performer ?? null,
      views: member?.views ?? null,
    };
  });
  const kept = raw.filter((l) => l.spans.length > 0 || l.mentions.length > 0);
  const maxImp = Math.max(1e-9, ...kept.map((l) => l.importanceRaw));
  const maxScreen = Math.max(1e-9, ...kept.map((l) => l.presence));
  const W = CHARACTER_INDEX_WEIGHTS;
  return kept
    .map(({ importanceRaw, ...l }) => {
      const importance = Math.round((importanceRaw / maxImp) * 100);
      const screen = Math.round((l.presence / maxScreen) * 100);
      const index =
        l.fame === null
          ? Math.round((W.importance * importance + W.screen * screen) / (W.importance + W.screen))
          : Math.round(W.importance * importance + W.screen * screen + W.fame * l.fame);
      return { ...l, importance, screen, index };
    })
    .sort((a, b) => b.index - a.index || b.presence - a.presence || b.mentions.length - a.mentions.length)
    .slice(0, limit);
}

/** "Index 88: importance 100, screen time 85, fame 74 (Audrey Hepburn, 3.1M Wikipedia views in the last year)" */
export function indexBreakdown(l: CharacterLane): string {
  const fame =
    l.fame === null
      ? "fame unknown (no matched performer), so importance and screen time carry it"
      : `fame ${l.fame}${l.performer ? ` (${l.performer}${l.views != null ? `, ${compactViews(l.views)} Wikipedia views in the last year` : ""})` : ""}`;
  return `Index ${l.index}: importance ${l.importance}, screen time ${l.screen}, ${fame}`;
}

function compactViews(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(n);
}

/* ---- The cut against the story --------------------------------------------- */

export interface Range {
  start: number;
  end: number;
}

function overlap(a: Range, b: Range): number {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

/** Share (0–1) of `spans` that the cut keeps. */
export function coverage(spans: Range[], cut: Range[]): number {
  const total = spans.reduce((sum, s) => sum + (s.end - s.start), 0);
  if (total <= 0) return 0;
  let kept = 0;
  for (const s of spans) for (const c of cut) kept += overlap(s, c);
  return Math.min(1, kept / total);
}

/** How many segments of the cut each character appears in. */
export function segmentsWith(lane: CharacterLane, cut: Range[]): number {
  return cut.filter((c) => lane.spans.some((s) => overlap(s, c) > 1)).length;
}

/* ---- Dragging out a segment ------------------------------------------------- */

export interface UnitPick {
  first: StoryUnit;
  last: StoryUnit;
  start: number;
  end: number;
  title: string;
}

/**
 * A dragged range becomes whole story units: every unit at least half inside
 * the range (or the unit under a short drag), from the first one's start to
 * the last one's end. Segments made this way always have clean story edges.
 */
export function unitsForRange(map: StoryMap, from: number, to: number): UnitPick | null {
  const a = Math.min(from, to);
  const b = Math.max(from, to);
  let picked = map.units.filter((u) => {
    const len = u.outerEnd - u.outerStart;
    return len > 0 && overlap({ start: u.outerStart, end: u.outerEnd }, { start: a, end: b }) / len >= 0.5;
  });
  if (picked.length === 0) {
    const mid = (a + b) / 2;
    const u = map.units.find((x) => mid >= x.outerStart && mid < x.outerEnd);
    picked = u ? [u] : [];
  }
  if (!picked.length) return null;
  const first = picked[0];
  const last = picked[picked.length - 1];
  return {
    first,
    last,
    start: first.start,
    end: last.end,
    title: picked.length === 1 ? first.title : `${first.title} to ${last.title}`,
  };
}

/** The unit under a time. */
export function unitAt(map: StoryMap, t: number): StoryUnit | undefined {
  return map.units.find((u) => t >= u.outerStart && t < u.outerEnd);
}
