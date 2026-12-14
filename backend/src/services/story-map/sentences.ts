/**
 * Sentences: the smallest unit a segment may start or end on.
 *
 * A segment that starts mid-sentence, or ends on "and then he—", is broken no
 * matter how good the story choice was. So every cut the pipeline makes lands
 * on a sentence edge, and each edge carries how clean it is: the silence
 * around it, and whether the speaker finished the thought.
 *
 * Built from Whisper's word timings (punctuation stays on the words).
 */

export interface Word {
  start: number;
  end: number;
  value: string;
}

export interface Sentence {
  /** "S1", "S2", … in timeline order. Models refer to sentences by id only. */
  id: string;
  index: number;
  start: number;
  end: number;
  text: string;
  /** Silence before the first word (seconds; to the source start for S1). */
  gapBefore: number;
  /** Silence after the last word (seconds; to the source end for the last). */
  gapAfter: number;
  /** Ends on . ? ! or … (a finished thought), not cut off by length or a pause. */
  complete: boolean;
}

/** End-of-sentence punctuation, allowing a closing quote or bracket after it. */
const SENTENCE_END = /[.?!…]["'”’)\]]*$/;
/** A pause this long ends a sentence even without punctuation. */
export const PAUSE_ENDS_SENTENCE_SEC = 1.2;
/** A run-on longer than this is split at its longest internal pause. */
export const MAX_SENTENCE_SEC = 20;

/** Abbreviations that end in a period but don't end a sentence. */
const ABBREVIATIONS = new Set(["mr.", "mrs.", "ms.", "dr.", "st.", "jr.", "sr.", "vs.", "mt.", "lt.", "sgt.", "capt.", "prof."]);

function endsSentence(value: string): boolean {
  const v = value.trim().toLowerCase();
  if (!SENTENCE_END.test(v)) return false;
  return !ABBREVIATIONS.has(v);
}

export function buildSentences(rawWords: Word[], duration: number): Sentence[] {
  const words = rawWords
    .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.value.trim())
    .map((w) => ({ start: w.start, end: Math.max(w.start, w.end), value: w.value.trim() }))
    .sort((a, b) => a.start - b.start);
  if (words.length === 0) return [];

  // Group words into sentences
  const groups: Array<{ words: Word[]; complete: boolean }> = [];
  let current: Word[] = [];
  const flush = (complete: boolean) => {
    if (current.length) groups.push({ words: current, complete });
    current = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const next = words[i + 1];
    current.push(w);
    if (endsSentence(w.value)) flush(true);
    else if (next && next.start - w.end >= PAUSE_ENDS_SENTENCE_SEC) flush(false);
  }
  flush(false);

  // Split run-ons at their longest internal pause until each fits
  const split: Array<{ words: Word[]; complete: boolean }> = [];
  const splitRunOn = (g: { words: Word[]; complete: boolean }) => {
    const span = g.words[g.words.length - 1].end - g.words[0].start;
    if (span <= MAX_SENTENCE_SEC || g.words.length < 4) {
      split.push(g);
      return;
    }
    let best = 1;
    let bestGap = -1;
    for (let i = 1; i < g.words.length; i++) {
      // Prefer a comma or other soft punctuation, then the longest silence
      const gap = g.words[i].start - g.words[i - 1].end + (/[,;:—–-]$/.test(g.words[i - 1].value) ? 0.25 : 0);
      if (gap > bestGap) {
        bestGap = gap;
        best = i;
      }
    }
    splitRunOn({ words: g.words.slice(0, best), complete: false });
    splitRunOn({ words: g.words.slice(best), complete: g.complete });
  };
  groups.forEach(splitRunOn);

  return split.map((g, index) => {
    const prev = split[index - 1];
    const next = split[index + 1];
    const start = g.words[0].start;
    const end = g.words[g.words.length - 1].end;
    return {
      id: `S${index + 1}`,
      index,
      start,
      end,
      text: g.words.map((w) => w.value).join(" ").replace(/\s+([,.?!…;:])/g, "$1"),
      gapBefore: Math.max(0, start - (prev ? prev.words[prev.words.length - 1].end : 0)),
      gapAfter: Math.max(0, (next ? next.words[0].start : Math.max(duration, end)) - end),
      complete: g.complete,
    };
  });
}

export type EdgeQuality = "clean" | "ok" | "tight";

/** How cleanly a cut can be made between this sentence and the next. */
export function edgeQualityAfter(s: Sentence): EdgeQuality {
  if (s.complete && s.gapAfter >= 0.6) return "clean";
  if ((s.complete && s.gapAfter >= 0.25) || s.gapAfter >= 1) return "ok";
  return "tight";
}

/** Lead-in before a segment's first word: half the silence, capped. */
export const MAX_LEAD_IN_SEC = 0.6;
/** Tail after a segment's last word, so the line can land. */
export const MAX_TAIL_SEC = 0.9;

/**
 * Exact times for a run of sentences: a little air before the first word and
 * after the last, never reaching into the neighbouring sentence.
 */
export function sentenceSpanTimes(first: Sentence, last: Sentence): { start: number; end: number } {
  const lead = Math.min(MAX_LEAD_IN_SEC, first.gapBefore / 2);
  const tail = Math.min(MAX_TAIL_SEC, last.gapAfter / 2);
  return { start: Math.max(0, first.start - lead), end: last.end + tail };
}
