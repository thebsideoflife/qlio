import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDispatch, useSelector, useStore } from "react-redux";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Loader2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Scissors,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  editStoryMap,
  getStoryMap,
  rebuildStoryMap,
  type StoryMapEdit,
  type StoryMapResponse,
  type StoryUnit,
  type StoryUnitRole,
} from "@/services/api";
import { addSegment, updateSegmentTitle } from "@/store/editorSlice";
import type { RootState } from "@/store/store";

const ROLE_LABELS: Record<StoryUnitRole, string> = {
  cold_open: "Cold open",
  setup: "Setup",
  inciting: "Inciting",
  rising: "Rising",
  turn: "Turn",
  climax: "Climax",
  resolution: "Resolution",
  button: "Button",
  aside: "Aside",
  recap: "Recap",
  tease: "Tease",
  credits: "Credits",
};

const POLL_MS = 5000;

/** "A" from "A", "Storyline A" or "A-story" (older maps stored the long form). */
function storyLetter(v: string | null): string | null {
  const m = v ? /^\s*(?:storyline\s+|story\s+)?([A-Za-z])(?:\b|-)/i.exec(v) : null;
  return m ? m[1].toUpperCase() : null;
}

function clock(t: number): string {
  const s = Math.max(0, Math.round(t));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

function length(t: number): string {
  const s = Math.round(t);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** Five small bars: a score you can read at a glance. */
function Score({ value, label }: { value: number; label: string }) {
  return (
    <span className="inline-flex items-center gap-1" title={`${label}: ${value} of 5`}>
      <span className="text-[10px] text-muted-foreground">{label}</span>
      <span className="inline-flex gap-[2px]" aria-hidden>
        {[1, 2, 3, 4, 5].map((n) => (
          <span key={n} className={cn("h-2.5 w-[3px] rounded-full", n <= value ? "bg-brand-500" : "bg-border")} />
        ))}
      </span>
    </span>
  );
}

/**
 * The Story Map in the IQ panel: the story units the editor cuts from. Seek to
 * a unit, add it to the cut, or correct the map (merge, split, rename) before
 * a cut runs.
 */
export function StoryMapSection({
  assetId,
  disabled,
  onSeek,
}: {
  assetId: string | null;
  disabled?: boolean;
  onSeek: (time: number) => void;
}) {
  const dispatch = useDispatch();
  const store = useStore<RootState>();
  const segments = useSelector((s: RootState) => s.editor.segments);
  const currentTime = useSelector((s: RootState) => s.editor.currentTime);
  const [data, setData] = useState<StoryMapResponse | null>(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ unit: string; title: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  const load = useCallback(async () => {
    if (!assetId) return;
    try {
      setData(await getStoryMap(assetId));
    } catch {
      setData((d) => d ?? { status: "none", updatedAt: null, map: null });
    }
  }, [assetId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll while the read runs
  useEffect(() => {
    if (data?.status !== "building") return;
    timer.current = window.setTimeout(() => void load(), POLL_MS);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [data, load]);

  const map = data?.status === "ready" ? data.map : null;
  const sentenceIndex = useMemo(() => new Map((map?.sentences ?? []).map((s) => [s.id, s.index])), [map]);

  const rebuild = async () => {
    if (!assetId) return;
    setError(null);
    setData((d) => ({ ...(d ?? { updatedAt: null, map: null }), status: "building" }));
    try {
      await rebuildStoryMap(assetId);
      window.setTimeout(() => void load(), POLL_MS);
    } catch {
      setError("Couldn't start the read. Try again.");
      void load();
    }
  };

  const correct = async (edit: StoryMapEdit) => {
    if (!assetId) return;
    setBusy(edit.unit);
    setError(null);
    try {
      const next = await editStoryMap(assetId, edit);
      setData((d) => (d ? { ...d, map: next } : d));
      setRenaming(null);
    } catch (err) {
      const message = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      setError(message || "Couldn't save that change. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const overlap = (u: StoryUnit) => segments.filter((s) => s.startTime < u.end && s.endTime > u.start);

  const addToCut = (u: StoryUnit) => {
    dispatch(addSegment({ atTime: u.start, endTime: u.end }));
    const id = store.getState().editor.selectedSegmentId;
    if (id) dispatch(updateSegmentTitle({ id, title: u.title }));
    onSeek(u.start);
  };

  if (!assetId) return null;

  const status = data?.status ?? "loading";
  const summary =
    status === "ready" && map
      ? `${map.units.length} units${data?.shots?.status === "ready" && data.shots.count ? `, ${data.shots.count} shots` : ""}`
      : status === "building"
        ? "Reading the script…"
        : status === "failed"
          ? "The read failed"
          : status === "none"
            ? "Not built yet"
            : "";

  return (
    <section className="rounded-lg border border-border bg-card/40" aria-label="Story units">
      <div className="flex items-center gap-2 px-3 py-2.5">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
          aria-expanded={open}
          disabled={!map}
        >
          {map ? (
            open ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
          ) : status === "building" ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-brand-500" />
          ) : status === "failed" ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-red-500" />
          ) : (
            <span className="h-4 w-4 shrink-0" />
          )}
          <span className="text-xs font-semibold">Story units</span>
          <span className="truncate text-xs text-muted-foreground">{summary}</span>
        </button>
        {(status === "none" || status === "failed" || (status === "ready" && open)) && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 shrink-0 px-2 text-xs"
            onClick={rebuild}
            disabled={disabled}
            title={status === "ready" ? "Read the whole script again; your corrections will be replaced" : undefined}
          >
            <RefreshCw className="mr-1 h-3.5 w-3.5" />
            {status === "ready" ? "Rebuild" : status === "failed" ? "Try again" : "Build"}
          </Button>
        )}
      </div>

      {status === "failed" && data?.error && <p className="px-3 pb-2.5 text-xs text-muted-foreground">{data.error}</p>}
      {error && <p className="px-3 pb-2.5 text-xs text-red-600 dark:text-red-400">{error}</p>}

      {map && open && (
        <div className="border-t border-border">
          {map.logline && <p className="px-3 pt-2.5 text-xs leading-relaxed text-muted-foreground">{map.logline}</p>}
          <ol className="max-h-[420px] overflow-y-auto py-1.5">
            {map.units.map((u, i) => {
              const inCut = overlap(u);
              const playing = currentTime >= u.outerStart && currentTime < u.outerEnd;
              const isOpen = expanded === u.id;
              const sentences = isOpen
                ? map.sentences.slice(sentenceIndex.get(u.first)!, sentenceIndex.get(u.last)! + 1)
                : [];
              return (
                <li
                  key={u.id}
                  className={cn(
                    "group border-l-2 px-3 py-2",
                    inCut.length ? "border-l-brand-500 bg-brand-500/[0.06]" : "border-l-transparent",
                    playing && "bg-muted/60",
                  )}
                >
                  <div className="flex items-start gap-2">
                    <button
                      type="button"
                      onClick={() => onSeek(u.start)}
                      className="w-10 shrink-0 pt-px text-left text-[11px] tabular-nums text-muted-foreground hover:text-foreground"
                      title="Go to this unit"
                    >
                      {clock(u.start)}
                    </button>
                    <div className="min-w-0 flex-1">
                      {renaming?.unit === u.id ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void correct({ action: "edit", unit: u.id, title: renaming.title });
                          }}
                        >
                          <Input
                            autoFocus
                            value={renaming.title}
                            onChange={(e) => setRenaming({ unit: u.id, title: e.target.value })}
                            onBlur={() => setRenaming(null)}
                            onKeyDown={(e) => e.key === "Escape" && setRenaming(null)}
                            className="h-7 text-xs"
                            maxLength={80}
                            aria-label="Unit title"
                          />
                        </form>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setExpanded(isOpen ? null : u.id)}
                          className="block w-full text-left text-xs font-medium leading-snug hover:text-foreground"
                          aria-expanded={isOpen}
                        >
                          {u.title}
                        </button>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-muted-foreground">
                        <span>{length(u.end - u.start)}</span>
                        <span>{ROLE_LABELS[u.role]}</span>
                        {storyLetter(u.storyline) && <span>Story {storyLetter(u.storyline)}</span>}
                        <Score value={u.standalone} label="Alone" />
                        <Score value={u.strength} label="Strength" />
                        {u.spoiler && <span className="text-red-600 dark:text-red-400">Spoiler</span>}
                        {u.needsVisual && <span className="text-gold">Needs the picture</span>}
                      </div>
                      {isOpen && (
                        <div className="mt-2 space-y-2">
                          {u.summary && <p className="text-xs leading-relaxed">{u.summary}</p>}
                          {u.who.length > 0 && <p className="text-[11px] text-muted-foreground">With {u.who.join(", ")}</p>}
                          <ol className="space-y-0.5 border-l border-border pl-2">
                            {sentences.map((s, k) => (
                              <li key={s.id} className="group/line flex items-start gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => onSeek(s.start)}
                                  className={cn(
                                    "min-w-0 flex-1 text-left text-[11px] leading-relaxed text-muted-foreground hover:text-foreground",
                                    s.id === u.hook && "text-foreground font-medium",
                                  )}
                                >
                                  {s.text}
                                </button>
                                {k > 0 && !disabled && (
                                  <button
                                    type="button"
                                    onClick={() => void correct({ action: "split", unit: u.id, at: s.id })}
                                    className="shrink-0 rounded px-1 text-[10px] text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover/line:opacity-100"
                                    title="Start a new unit at this line"
                                  >
                                    <Scissors className="inline h-3 w-3" /> Split
                                  </button>
                                )}
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      {busy === u.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                      ) : (
                        <>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6"
                            onClick={() => addToCut(u)}
                            disabled={disabled || inCut.length > 0}
                            title={inCut.length ? "Already in the cut" : "Add to the cut"}
                            aria-label={`Add ${u.title} to the cut`}
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon" className="h-6 w-6" disabled={disabled} aria-label={`More for ${u.title}`}>
                                <MoreHorizontal className="h-3.5 w-3.5" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onSelect={() => setRenaming({ unit: u.id, title: u.title })}>Rename</DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => setExpanded(u.id)}>Split…</DropdownMenuItem>
                              {i < map.units.length - 1 && (
                                <DropdownMenuItem onSelect={() => void correct({ action: "merge", unit: u.id })}>
                                  Merge with next
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}
