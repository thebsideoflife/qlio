/**
 * The numbers behind the Story view, kept out of the component so they can be
 * tested: pulse curves on a common grid, character lanes, what the current cut
 * covers, and turning a dragged range into a well-formed segment.
 */
import type { StoryMap, StoryUnit } from "@/services/api";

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
}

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
export function characterLanes(map: StoryMap, limit = 8): CharacterLane[] {
  const lanes = map.characters.map((c) => {
    const keys = nameKeys(c.name);
    const inUnit = (u: StoryUnit) => u.who.some((w) => keys.some((k) => mentionsKey(w, k) || w.toLowerCase() === k));
    const spans = map.units.filter(inUnit).map((u) => ({ start: u.outerStart, end: u.outerEnd, unit: u.id }));
    const mentions = map.sentences.filter((s) => keys.some((k) => mentionsKey(s.text, k))).map((s) => s.start);
    const time = spans.reduce((sum, s) => sum + (s.end - s.start), 0);
    return { name: c.name, description: c.description, spans, mentions, presence: map.duration > 0 ? time / map.duration : 0 };
  });
  return lanes
    .filter((l) => l.spans.length > 0 || l.mentions.length > 0)
    .sort((a, b) => b.presence - a.presence || b.mentions.length - a.mentions.length)
    .slice(0, limit);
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
