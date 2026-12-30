/**
 * Script-aware framing (test). Re-checks each shot's crop using the script and
 * who is speaking, keeps today's framing, and lets the producer flip between
 * the two in the preview before choosing.
 */
import { useCallback, useEffect, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Crop, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { RootState } from "@/store/store";
import { setSegmentKeyframes } from "@/store/editorSlice";
import { getFramingTrial, startFramingTrial, type FramingTrial } from "@/services/api";
import { cn } from "@/lib/utils";

type Mode = "current" | "trial";

export function FramingTrialCard({ projectId, onSeek }: { projectId: string; onSeek?: (time: number) => void }) {
  const dispatch = useDispatch();
  const segments = useSelector((s: RootState) => s.editor.segments);
  const [trial, setTrial] = useState<FramingTrial | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    try {
      setTrial(await getFramingTrial(projectId));
    } catch {
      /* the card just stays as it was */
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (trial?.status !== "running") return;
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [trial?.status, load]);

  // Which framing the preview is on: the trial's, if every trial segment shows its keyframes
  const ids = (kfs: Array<{ id: string }> | undefined) => (kfs ?? []).map((k) => k.id).join(",");
  const trialSegs = Object.entries(trial?.segments ?? {});
  const mode: Mode =
    trialSegs.length > 0 &&
    trialSegs.every(([id, v]) => {
      const seg = segments.find((s) => s.id === id);
      return !seg || ids(seg.framing?.keyframes) === ids(v.next);
    })
      ? "trial"
      : "current";

  const apply = (to: Mode) => {
    for (const [id, v] of trialSegs) {
      if (!segments.some((s) => s.id === id)) continue;
      dispatch(setSegmentKeyframes({ segmentId: id, keyframes: to === "trial" ? v.next : v.previous }));
    }
  };

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      setTrial(await startFramingTrial(projectId));
    } catch (err) {
      const e = err as { response?: { data?: { error?: string } } };
      setError(e.response?.data?.error ?? "Couldn't start it. Try again.");
    } finally {
      setStarting(false);
    }
  };

  const changed = (trial?.shots ?? []).filter((s) => s.changed);
  const shown = showAll ? changed : changed.slice(0, 6);

  return (
    <section className="rounded-lg border border-border bg-card/40 p-3 text-xs">
      <h3 className="flex items-center gap-1.5 text-sm font-medium">
        <Crop className="h-4 w-4" /> Script-aware framing <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">Test</span>
      </h3>

      {(!trial || trial.status === "failed") && (
        <>
          <p className="mt-1 text-muted-foreground">
            Re-checks every shot's crop using the script and who's speaking. Your current framing is kept, so you can compare
            before choosing. Takes a few minutes and a small AI cost.
          </p>
          {trial?.status === "failed" && <p className="mt-2 text-red-600">{trial.error ?? "It didn't finish."}</p>}
          <Button size="sm" className="mt-2 h-7 text-xs" disabled={starting} onClick={() => void start()}>
            {starting ? "Starting…" : trial?.status === "failed" ? "Try again" : "Try it on this cut"}
          </Button>
        </>
      )}

      {trial?.status === "running" && (
        <p className="mt-2 flex items-center gap-1.5 text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking each shot against the script… this takes a few minutes.
        </p>
      )}

      {trial?.status === "ready" && (
        <>
          <p className="mt-1 text-muted-foreground">
            Changed {trial.shotsChanged ?? 0} of {trial.shotsChecked ?? 0} shots. Flip between them in the preview.
          </p>
          <div className="mt-2 inline-flex rounded-md border border-border p-0.5" role="group" aria-label="Framing shown">
            {(["current", "trial"] as Mode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => apply(m)}
                aria-pressed={mode === m}
                className={cn("rounded px-2.5 py-1 font-medium", mode === m ? "bg-foreground text-background" : "hover:bg-muted")}
              >
                {m === "current" ? "Current" : "Script-aware"}
              </button>
            ))}
          </div>
          {changed.length > 0 && (
            <>
              <p className="mt-3 text-muted-foreground">Red is today's crop, green is the new one. Click to jump there.</p>
              <ul className="mt-1.5 grid grid-cols-2 gap-1.5">
                {shown.map((s) => (
                  <li key={s.n}>
                    <button type="button" onClick={() => onSeek?.(s.start)} className="block w-full text-left">
                      {s.stillUrl ? (
                        <img src={s.stillUrl} alt={`Shot at ${s.start.toFixed(1)}s`} className="w-full rounded" loading="lazy" />
                      ) : (
                        <div className="aspect-video w-full rounded bg-muted" />
                      )}
                      <span className="mt-0.5 line-clamp-2 block text-[11px] text-muted-foreground">{s.why || s.who.join(", ")}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {changed.length > shown.length && (
                <button type="button" onClick={() => setShowAll(true)} className="mt-1.5 text-brand-700 hover:underline dark:text-brand-300">
                  Show all {changed.length}
                </button>
              )}
            </>
          )}
          <button type="button" onClick={() => void start()} disabled={starting} className="mt-3 block text-muted-foreground hover:underline">
            Run it again
          </button>
        </>
      )}
      {error && <p className="mt-2 text-red-600">{error}</p>}
    </section>
  );
}
