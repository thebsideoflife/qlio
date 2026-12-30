/**
 * Where the longest-part limit cut a scene in two: back-to-back parts whose
 * seam falls inside one Narrative IQ story unit, and which together run past
 * the limit (so the split was forced by length, not chosen by the story).
 */
export interface SplitPart {
  id: string;
  startTime: number;
  endTime: number;
  title?: string;
}

export interface SplitUnit {
  id: string;
  title: string;
  start: number;
  end: number;
}

export interface LengthSplit {
  firstId: string;
  secondId: string;
  /** 0-based index of the first part in story order. */
  partIndex: number;
  seam: number;
  unitTitle: string;
  together: number;
  limit: number;
}

/** YouTube Shorts run up to three minutes. */
export const SHORTS_MAX_SEC = 180;

export function findLengthSplits(
  segments: SplitPart[],
  units: SplitUnit[] | null | undefined,
  limit: number | null | undefined,
): LengthSplit[] {
  if (!units?.length || !limit || limit <= 0) return [];
  const sorted = [...segments].sort((a, b) => a.startTime - b.startTime);
  const out: LengthSplit[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    // Back to back: nothing (or under a second) dropped between them
    if (b.startTime - a.endTime > 1 || b.startTime < a.endTime - 1) continue;
    const together = b.endTime - a.startTime;
    if (together <= limit + 1) continue;
    const seam = (a.endTime + b.startTime) / 2;
    // The seam sits well inside one story unit, not on its edge
    const unit = units.find((u) => u.start < seam - 2 && u.end > seam + 2);
    if (!unit) continue;
    out.push({ firstId: a.id, secondId: b.id, partIndex: i, seam, unitTitle: unit.title, together, limit });
  }
  return out;
}

export function formatClock(sec: number): string {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
