/**
 * Signal 1, free: how much of the cut the agent delivered did the producer
 * keep? Compares the delivered segments with the project's segments now.
 * A segment counts as kept when a current segment covers most of it; edge
 * moves are measured on those matches. Pure: no I/O.
 */

export interface Span {
  start: number;
  end: number;
  title?: string;
}

export interface CutComparison {
  delivered: number;
  current: number;
  /** Delivered segments still in the cut (matched), dropped, and segments the producer added. */
  kept: number;
  dropped: number;
  added: number;
  /** kept / delivered (0–1). */
  keptRate: number;
  /** Time overlap of the two cuts: |delivered ∩ current| / |delivered ∪ current| (0–1). */
  timeAgreement: number;
  /** Seconds each kept segment's edges moved (median, and the largest). */
  medianEdgeMove: number;
  maxEdgeMove: number;
  deliveredRuntime: number;
  currentRuntime: number;
  /** The producer hasn't changed anything. */
  untouched: boolean;
}

/** A delivered segment is kept when a current one covers at least this share of it. */
export const KEPT_COVERAGE = 0.5;

const len = (s: Span) => Math.max(0, s.end - s.start);
const overlap = (a: Span, b: Span) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

function union(spans: Span[]): Span[] {
  const sorted = [...spans].filter((s) => len(s) > 0).sort((a, b) => a.start - b.start);
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

const total = (spans: Span[]) => union(spans).reduce((sum, s) => sum + len(s), 0);

function intersect(a: Span[], b: Span[]): number {
  const ua = union(a);
  const ub = union(b);
  let sum = 0;
  for (const x of ua) for (const y of ub) sum += overlap(x, y);
  return sum;
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function compareCuts(delivered: Span[], current: Span[]): CutComparison {
  const used = new Set<number>();
  const moves: number[] = [];
  let kept = 0;
  for (const d of delivered) {
    // Best current match by overlap, each current segment used once
    let best = -1;
    let bestOverlap = 0;
    current.forEach((c, i) => {
      const o = overlap(d, c);
      if (!used.has(i) && o > bestOverlap) {
        best = i;
        bestOverlap = o;
      }
    });
    if (best >= 0 && len(d) > 0 && bestOverlap / len(d) >= KEPT_COVERAGE) {
      used.add(best);
      kept++;
      const c = current[best];
      moves.push(Math.abs(c.start - d.start), Math.abs(c.end - d.end));
    }
  }
  const inter = intersect(delivered, current);
  const uni = total(delivered) + total(current) - inter;
  const untouched =
    delivered.length === current.length &&
    delivered.every((d, i) => Math.abs(d.start - current[i].start) < 0.05 && Math.abs(d.end - current[i].end) < 0.05);
  return {
    delivered: delivered.length,
    current: current.length,
    kept,
    dropped: delivered.length - kept,
    added: current.length - used.size,
    keptRate: delivered.length ? kept / delivered.length : 0,
    timeAgreement: uni > 0 ? inter / uni : 1,
    medianEdgeMove: median(moves),
    maxEdgeMove: moves.length ? Math.max(...moves) : 0,
    deliveredRuntime: total(delivered),
    currentRuntime: total(current),
    untouched,
  };
}
