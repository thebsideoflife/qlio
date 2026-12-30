/**
 * Calls out parts that open badly (mid-shot, no breath, partway through a
 * sentence) and lets the producer pick a better start or keep it as is.
 */
import { useMemo, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { AlertTriangle, Check, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { RootState } from "@/store/store";
import { finalizeSegmentEdit, updateSegmentTime } from "@/store/editorSlice";
import { findRoughBreaks, ISSUE_LABEL, type RoughBreak } from "@/lib/partBreaks";

const keptKey = (projectId: string) => `qlio.keptBreaks.${projectId}`;
const breakId = (b: RoughBreak) => `${b.segmentId}@${b.start.toFixed(2)}`;

function readKept(projectId: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(keptKey(projectId)) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

export function RoughBreaksCard({
  projectId,
  cuts,
  disabled,
  onSeek,
}: {
  projectId: string;
  cuts: number[] | null | undefined;
  disabled?: boolean;
  onSeek?: (time: number) => void;
}) {
  const dispatch = useDispatch();
  const segments = useSelector((s: RootState) => s.editor.segments);
  const words = useSelector((s: RootState) => s.editor.sourceWords);
  const [kept, setKept] = useState(() => readKept(projectId));

  const breaks = useMemo(
    () => findRoughBreaks(segments, words, cuts).filter((b) => !kept.has(breakId(b))),
    [segments, words, cuts, kept],
  );
  if (!breaks.length) return null;

  const keep = (b: RoughBreak) => {
    const next = new Set(kept).add(breakId(b));
    setKept(next);
    try {
      localStorage.setItem(keptKey(projectId), JSON.stringify([...next]));
    } catch {
      /* per-browser convenience only */
    }
  };

  const move = (b: RoughBreak, start: number) => {
    const seg = segments.find((s) => s.id === b.segmentId);
    if (!seg) return;
    dispatch(updateSegmentTime({ id: seg.id, start, end: seg.endTime }));
    dispatch(finalizeSegmentEdit());
    onSeek?.(start);
  };

  return (
    <section className="rounded-lg border border-amber-300/70 bg-amber-50/60 p-3 dark:border-amber-500/40 dark:bg-amber-950/20">
      <h3 className="flex items-center gap-1.5 text-sm font-medium">
        <AlertTriangle className="h-4 w-4 text-amber-600" />
        {breaks.length === 1 ? "1 part opens roughly" : `${breaks.length} parts open roughly`}
      </h3>
      <p className="mt-0.5 text-xs text-muted-foreground">Pick a better start, or keep it if it plays well.</p>
      <ul className="mt-3 space-y-3">
        {breaks.map((b) => (
          <li key={breakId(b)} className="rounded-md bg-background/80 p-2.5 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-medium">Part {b.partIndex + 1}</p>
                <p className="text-muted-foreground">{b.issues.map((i) => ISSUE_LABEL[i]).join(" · ")}</p>
              </div>
              <button
                type="button"
                onClick={() => onSeek?.(Math.max(0, b.start - 3))}
                className="flex shrink-0 items-center gap-1 text-brand-700 hover:underline dark:text-brand-300"
              >
                <Play className="h-3 w-3" /> Hear it
              </button>
            </div>
            <p className="mt-1.5 leading-relaxed">
              <span className="text-muted-foreground">…{b.before}</span>{" "}
              <span className="font-medium">| {b.after}…</span>
            </p>
            <div className="mt-2 flex flex-col gap-1.5">
              {b.fixes.map((fix) => (
                <Button
                  key={fix.kind}
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  className="h-auto justify-start whitespace-normal py-1.5 text-left text-xs"
                  onClick={() => move(b, fix.start)}
                >
                  {fix.label}
                </Button>
              ))}
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                className="h-7 justify-start text-xs"
                onClick={() => keep(b)}
              >
                <Check className="mr-1 h-3.5 w-3.5" /> Keep as is
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
