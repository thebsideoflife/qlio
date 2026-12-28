/**
 * Where a part opens badly: on the tail of a shot, with no breath between
 * lines, or partway through someone's sentence. Each finding carries the
 * starts a producer can pick instead, so Studio can ask rather than guess.
 */
import type { CaptionWord } from "@/remotion/types";

export interface BreakSegment {
  id: string;
  startTime: number;
  endTime: number;
  title?: string;
}

export type BreakIssue = "mid-shot" | "no-pause" | "mid-sentence";

export interface BreakFix {
  kind: "camera-cut" | "next-line" | "sentence-start";
  start: number;
  label: string;
}

export interface RoughBreak {
  segmentId: string;
  partIndex: number;
  start: number;
  issues: BreakIssue[];
  /** The words heard just before the part opens, for context. */
  before: string;
  /** The words the part opens on. */
  after: string;
  fixes: BreakFix[];
}

const PAUSE_SEC = 0.35;
const CUT_NEAR_SEC = 0.4;
const SEARCH_SEC = 4;

const endsSentence = (value: string) => /[.!?…]["'”’)\]]*$/.test(value.trim());
const clean = (value: string) => value.replace(/\n+$/, "").trim();

function wordsText(words: CaptionWord[]): string {
  return words.map((w) => clean(w.value)).filter(Boolean).join(" ");
}

const fmt = (t: number) => {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
};

/**
 * Check every part's opening. `cuts` are detected camera cuts in source
 * seconds (sorted or not); with none, the mid-shot check is skipped.
 */
export function findRoughBreaks(
  segments: BreakSegment[],
  sourceWords: CaptionWord[],
  cuts: number[] | null | undefined,
): RoughBreak[] {
  const words = [...sourceWords].filter((w) => clean(w.value)).sort((a, b) => a.start - b.start);
  if (!words.length) return [];
  const shotCuts = [...(cuts ?? [])].sort((a, b) => a - b);
  const sorted = [...segments].sort((a, b) => a.startTime - b.startTime);
  const out: RoughBreak[] = [];

  sorted.forEach((seg, index) => {
    const start = seg.startTime;
    const firstIdx = words.findIndex((w) => w.start >= start - 0.05);
    if (firstIdx <= 0) return;
    const first = words[firstIdx];
    const prev = words[firstIdx - 1];
    // Speech that opens well into the part (more than a few seconds of picture first) isn't a cut into speech
    if (first.start - start > 2) return;

    const issues: BreakIssue[] = [];
    const gap = first.start - prev.end;
    const midSentence = !endsSentence(prev.value);
    if (midSentence) issues.push("mid-sentence");
    else if (gap < PAUSE_SEC) issues.push("no-pause");
    const cutNear = shotCuts.some((c) => Math.abs(c - start) <= CUT_NEAR_SEC);
    if (shotCuts.length && !cutNear && prev.end > start - 1.5) issues.push("mid-shot");
    if (!issues.length) return;
    // A clean line change on a camera cut is fine even without a pause
    if (issues.length === 1 && issues[0] === "no-pause" && cutNear) return;

    const lo = index > 0 ? sorted[index - 1].startTime + 1 : 0;
    const hi = Math.min(seg.endTime - 1, start + SEARCH_SEC);
    const fixes: BreakFix[] = [];

    // The nearest camera cut that doesn't land mid-word
    const inWord = (t: number) => words.some((w) => w.start < t - 0.05 && w.end > t + 0.05);
    const cut = shotCuts
      .filter((c) => c >= Math.max(lo, start - SEARCH_SEC) && c <= hi && Math.abs(c - start) > 0.05 && !inWord(c))
      .sort((a, b) => Math.abs(a - start) - Math.abs(b - start))[0];
    if (cut != null) {
      fixes.push({ kind: "camera-cut", start: cut, label: `Start on the camera cut at ${fmt(cut)}` });
    }

    // The next line that follows a real pause after a finished sentence
    for (let i = firstIdx + 1; i < words.length && words[i].start <= hi; i++) {
      if (endsSentence(words[i - 1].value) && words[i].start - words[i - 1].end >= PAUSE_SEC) {
        const t = Math.max(words[i - 1].end + 0.05, words[i].start - 0.15);
        fixes.push({ kind: "next-line", start: t, label: `Start on the next line, “${wordsText(words.slice(i, i + 4))}…”` });
        break;
      }
    }

    // Back to where the interrupted sentence begins
    if (midSentence) {
      let i = firstIdx - 1;
      while (i > 0 && !endsSentence(words[i - 1].value) && words[i].start > lo) i--;
      if (words[i].start > lo && start - words[i].start <= 12) {
        const t = Math.max(lo, words[i].start - 0.15);
        fixes.push({ kind: "sentence-start", start: t, label: `Start where the sentence begins, “${wordsText(words.slice(i, i + 4))}…”` });
      }
    }

    out.push({
      segmentId: seg.id,
      partIndex: index,
      start,
      issues,
      before: wordsText(words.slice(Math.max(0, firstIdx - 6), firstIdx)),
      after: wordsText(words.slice(firstIdx, firstIdx + 6)),
      fixes,
    });
  });
  return out;
}

export const ISSUE_LABEL: Record<BreakIssue, string> = {
  "mid-shot": "Opens mid-shot",
  "no-pause": "No pause before the first line",
  "mid-sentence": "Opens partway through a sentence",
};
