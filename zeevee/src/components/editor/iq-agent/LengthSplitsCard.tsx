/**
 * Parts the longest-part limit split mid-scene. Says so, and offers to join
 * them into the one longer part the story wants (or keep the split).
 */
import { useMemo, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Play, Scissors } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { RootState } from "@/store/store";
import { joinSegments } from "@/store/editorSlice";
import { findLengthSplits, formatClock, SHORTS_MAX_SEC, type LengthSplit, type SplitUnit } from "@/lib/lengthSplits";

const keptKey = (projectId: string) => `qlio.keptSplits.${projectId}`;
const splitId = (s: LengthSplit) => `${s.firstId}|${s.secondId}`;

function readKept(projectId: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(keptKey(projectId)) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

export function LengthSplitsCard({
  projectId,
  units,
  disabled,
  onSeek,
}: {
  projectId: string;
  units: SplitUnit[] | null | undefined;
  disabled?: boolean;
  onSeek?: (time: number) => void;
}) {
  const dispatch = useDispatch();
  const segments = useSelector((s: RootState) => s.editor.segments);
  const limit = useSelector((s: RootState) => s.editor.generationMetadata?.maxSegmentDuration ?? null);
  const [kept, setKept] = useState(() => readKept(projectId));

  const splits = useMemo(
    () => findLengthSplits(segments, units, limit).filter((s) => !kept.has(splitId(s))),
    [segments, units, limit, kept],
  );
  if (!splits.length) return null;

  const keep = (s: LengthSplit) => {
    const next = new Set(kept).add(splitId(s));
    setKept(next);
    try {
      localStorage.setItem(keptKey(projectId), JSON.stringify([...next]));
    } catch {
      /* per-browser convenience only */
    }
  };

  return (
    <section className="rounded-lg border border-sky-300/70 bg-sky-50/60 p-3 dark:border-sky-500/40 dark:bg-sky-950/20">
      <h3 className="flex items-center gap-1.5 text-sm font-medium">
        <Scissors className="h-4 w-4 text-sky-600" />
        {splits.length === 1 ? "1 scene was split to fit" : `${splits.length} scenes were split to fit`}
      </h3>
      <p className="mt-0.5 text-xs text-muted-foreground">
        These parts are one scene, cut in two to stay under your {formatClock(splits[0].limit)} longest part.
      </p>
      <ul className="mt-3 space-y-3">
        {splits.map((s) => (
          <li key={splitId(s)} className="rounded-md bg-background/80 p-2.5 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-medium">
                  Parts {s.partIndex + 1} and {s.partIndex + 2}
                </p>
                <p className="text-muted-foreground">
                  “{s.unitTitle}”, {formatClock(s.together)} together
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSeek?.(Math.max(0, s.seam - 4))}
                className="flex shrink-0 items-center gap-1 text-brand-700 hover:underline dark:text-brand-300"
              >
                <Play className="h-3 w-3" /> Hear the split
              </button>
            </div>
            {s.together > SHORTS_MAX_SEC && (
              <p className="mt-1.5 text-amber-700 dark:text-amber-400">
                Joined, it runs past 3:00, too long for a YouTube Short.
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                className="h-7 text-xs"
                onClick={() => dispatch(joinSegments({ firstId: s.firstId, secondId: s.secondId }))}
              >
                Join into one {formatClock(s.together)} part
              </Button>
              <Button size="sm" variant="ghost" disabled={disabled} className="h-7 text-xs" onClick={() => keep(s)}>
                Keep split
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
