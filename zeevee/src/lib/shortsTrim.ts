/**
 * Where a part can end to fit a YouTube Short (3:00 with its intro): the last
 * finished sentence inside the allowance, with a breath after it, so the
 * trimmed part still ends on a line rather than mid-word.
 */
import type { CaptionWord } from "@/remotion/types";

export const SHORTS_MAX_SEC = 180;

const endsSentence = (v: string) => /[.!?…]["'”’)\]]*$/.test(v.replace(/\n+$/, "").trim());

/** The new end time (source seconds), or null when the part already fits or can't be trimmed sensibly. */
export function shortsTrimEnd(
  seg: { startTime: number; endTime: number },
  words: CaptionWord[],
  introSec = 0,
  maxSec = SHORTS_MAX_SEC,
): number | null {
  const limit = seg.startTime + maxSec - introSec - 0.25; // a little under, for frame rounding
  if (seg.endTime <= limit + 0.25) return null;
  const inside = words.filter((w) => w.start >= seg.startTime && w.end <= limit).sort((a, b) => a.start - b.start);
  if (!inside.length) return null;
  // Prefer a sentence end in the last 40% of the allowance
  const floor = seg.startTime + (limit - seg.startTime) * 0.6;
  for (let i = inside.length - 1; i >= 0 && inside[i].end >= floor; i--) {
    if (endsSentence(inside[i].value)) {
      const next = words.find((w) => w.start >= inside[i].end);
      const air = next ? Math.min(0.4, (next.start - inside[i].end) / 2) : 0.4;
      return Math.min(limit, inside[i].end + Math.max(0.05, air));
    }
  }
  return Math.min(limit, inside[inside.length - 1].end + 0.1);
}
