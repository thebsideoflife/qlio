import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Plus, Sparkles, X as CloseIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { getStoryMap, type StoryMap, type StoryMapResponse, type StoryUnit } from "@/services/api";
import {
  characterLanes,
  coverage,
  cutPaceCurve,
  loudnessCurve,
  segmentsWith,
  speechCurve,
  unitAt,
  unitsForRange,
  type Curve,
  type Range,
} from "@/lib/storyView";

/** Feel colours: warm golds for the light side, orange and reds for tension and loss. */
const FEEL: Record<NonNullable<StoryUnit["feel"]>, { color: string; label: string }> = {
  warm: { color: "#ECBC6C", label: "Warm" },
  funny: { color: "#F6DDB0", label: "Funny" },
  tense: { color: "#FF6A33", label: "Tense" },
  provocative: { color: "#C2557A", label: "Provocative" },
  dark: { color: "#7A2E22", label: "Dark" },
  low_key: { color: "#57534E", label: "Low-key" },
};
/** One colour per character lane, distinct from the feel palette. */
const LANE_COLORS = ["#FF8559", "#ECBC6C", "#7FB7A8", "#C2557A", "#9C9BD4", "#D9A458", "#8FB3D9", "#B99A7A"];

const LABEL_W = 132;
const PAD_R = 12;

function clock(t: number): string {
  const s = Math.max(0, Math.round(t));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** Width of an element that may mount later (a callback ref, so it attaches whenever it appears). */
function useWidth<T extends HTMLElement>() {
  const [el, setElState] = useState<T | null>(null);
  const [width, setWidth] = useState(800);
  // Measure on mount too: ResizeObserver only reports on a rendered frame, which a hidden tab never gets.
  const setEl = useCallback((node: T | null) => {
    setElState(node);
    if (node) {
      const cs = getComputedStyle(node);
      const inner = node.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (inner > 0) setWidth(Math.max(320, inner));
    }
  }, []);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(320, entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width] as const;
}

function curvePath(curve: Curve, x: (t: number) => number, top: number, height: number, area: boolean): string {
  const pts = curve.values.map((v, i) => [x((i + 0.5) * curve.binSec), top + height - v * height] as const);
  if (!pts.length) return "";
  const line = pts.map(([px, py], i) => `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`).join("");
  return area ? `${line}L${pts[pts.length - 1][0].toFixed(1)},${top + height}L${pts[0][0].toFixed(1)},${top + height}Z` : line;
}

/**
 * The whole story on one timeline: acts and chapters, every story unit by
 * how it plays, the pulse (loudness, cut pace, speech), and who is in it.
 * The current cut sits on top in gold. Click to seek, drag to make a segment
 * from whole story units, pick a character to start a cut about them.
 */
export function StoryView({
  assetId,
  currentTime,
  segments,
  onSeek,
  onAddSegment,
  onCutAbout,
  onClose,
}: {
  assetId: string | null;
  currentTime: number;
  segments: Range[];
  onSeek: (t: number) => void;
  onAddSegment: (start: number, end: number, title: string) => void;
  onCutAbout: (instructions: string) => void;
  onClose: () => void;
}) {
  const [data, setData] = useState<StoryMapResponse | null>(null);
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const [focusLane, setFocusLane] = useState<string | null>(null);
  const [showCut, setShowCut] = useState(true);
  const [wrapRef, width] = useWidth<HTMLDivElement>();
  const dragStart = useRef<{ x: number; t: number } | null>(null);

  useEffect(() => {
    if (!assetId) return;
    let alive = true;
    const load = () =>
      getStoryMap(assetId)
        .then((r) => alive && setData(r))
        .catch(() => alive && setData({ status: "failed", error: "Couldn't load the story.", updatedAt: null, map: null }));
    void load();
    return () => {
      alive = false;
    };
  }, [assetId]);

  const map: StoryMap | null = data?.status === "ready" ? data.map : null;
  const duration = map?.duration ?? 1;
  const plotW = Math.max(100, width - LABEL_W - PAD_R);
  const x = (t: number) => LABEL_W + (t / duration) * plotW;
  const tAt = (px: number) => Math.max(0, Math.min(duration, ((px - LABEL_W) / plotW) * duration));

  const lanes = useMemo(() => (map ? characterLanes(map) : []), [map]);
  const loud = useMemo(() => (map ? loudnessCurve(data?.shots?.loudness ?? [], map.duration) : null), [map, data]);
  const pace = useMemo(() => (map ? cutPaceCurve(data?.shots?.cuts ?? [], map.duration) : null), [map, data]);
  const speech = useMemo(() => (map ? speechCurve(map) : null), [map]);
  const moments = useMemo(() => (map ? [...map.moments].sort((a, b) => a.time - b.time) : []), [map]);
  const deaths = moments.filter((m) => m.kind === "death");
  const highlights = moments.filter((m) => m.kind !== "death");
  const chapters = map?.chapters ?? [];
  const acts = map?.acts ?? [];
  const current = map ? unitAt(map, currentTime) : undefined;
  const currentChapter = chapters.find((c) => currentTime >= c.start && currentTime < c.end);
  const nextHighlight = highlights.findIndex((m) => m.time > currentTime);
  const currentHighlight = nextHighlight === -1 ? highlights.length - 1 : nextHighlight - 1;
  const cutRuntime = segments.reduce((s, r) => s + Math.max(0, r.end - r.start), 0);
  const pick = drag && Math.abs(x(drag.to) - x(drag.from)) > 6 && map ? unitsForRange(map, drag.from, drag.to) : null;

  if (!assetId) return null;
  if (!map) {
    return (
      <div className="flex h-full items-center justify-center gap-2 bg-background text-sm text-muted-foreground">
        {data?.status === "building" || !data ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
        {data?.status === "building"
          ? "Reading the story…"
          : data?.status === "failed"
            ? data.error ?? "The story couldn't be read."
            : data?.status === "none"
              ? "No Story Map yet. Build one from the IQ panel."
              : "Loading the story…"}
        <Button variant="ghost" size="sm" onClick={onClose} className="ml-2">
          Back to video
        </Button>
      </div>
    );
  }

  // Row layout
  const ROW = { acts: 16, chapters: 26, beats: 30, pulse: 96, lane: 22, axis: 20 };
  let y = 8;
  const yActs = y;
  y += ROW.acts + 4;
  const yChapters = y;
  y += ROW.chapters + 6;
  const yBeats = y;
  y += ROW.beats + 18;
  const yPulse = y;
  y += ROW.pulse + 18;
  const yLanes = y;
  y += lanes.length * ROW.lane + 6;
  const yAxis = y;
  const height = y + ROW.axis;
  const ticks = Array.from({ length: Math.floor(duration / 600) + 1 }, (_, i) => i * 600).filter((t) => t <= duration);

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    const px = e.nativeEvent.offsetX;
    if (px < LABEL_W) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    dragStart.current = { x: px, t: tAt(px) };
    setDrag(null);
  };
  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const px = e.nativeEvent.offsetX;
    setHover(px >= LABEL_W ? { x: px, t: tAt(px) } : null);
    if (dragStart.current && Math.abs(px - dragStart.current.x) > 6) setDrag({ from: dragStart.current.t, to: tAt(px) });
  };
  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const start = dragStart.current;
    dragStart.current = null;
    if (!start) return;
    if (Math.abs(e.nativeEvent.offsetX - start.x) <= 6) {
      setDrag(null);
      onSeek(start.t);
    }
  };

  const hoverUnit = hover ? unitAt(map, hover.t) : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex items-start justify-between gap-4 border-b border-border px-5 py-3">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-sm font-semibold">Story</h2>
          {map.logline && <p className="max-w-3xl truncate text-xs text-muted-foreground">{map.logline}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {segments.length > 0 && (
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" className="accent-[#D9A458]" checked={showCut} onChange={(e) => setShowCut(e.target.checked)} />
              Show the cut ({segments.length} segments, {clock(cutRuntime)})
            </label>
          )}
          <Button variant="ghost" size="sm" onClick={onClose}>
            <CloseIcon className="mr-1 h-3.5 w-3.5" />
            Back to video
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Lanes */}
        <div ref={wrapRef} className="relative min-w-0 flex-1 overflow-y-auto px-3 py-2">
          <svg
            width={width}
            height={height}
            className="block select-none touch-none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={() => setHover(null)}
            role="img"
            aria-label="Story timeline"
          >
            {/* The cut, behind everything */}
            {showCut &&
              segments.map((s, i) => (
                <rect key={i} x={x(s.start)} y={yChapters} width={Math.max(1, x(s.end) - x(s.start))} height={yAxis - yChapters} fill="#D9A458" opacity={0.14} />
              ))}

            {/* Acts */}
            <text x={0} y={yActs + 11} className="fill-muted-foreground text-[10px]">Acts</text>
            {acts.map((a, i) => (
              <g key={i}>
                <line x1={x(a.start)} x2={x(a.start)} y1={yActs} y2={yAxis} stroke="currentColor" className="text-border" strokeDasharray={i ? "3 3" : undefined} />
                <text x={x(a.start) + 4} y={yActs + 11} className="fill-muted-foreground text-[10px] font-semibold">{a.title}</text>
              </g>
            ))}

            {/* Chapters */}
            <text x={0} y={yChapters + 16} className="fill-muted-foreground text-[10px]">Chapters</text>
            {chapters.map((c, i) => {
              const w = x(c.end) - x(c.start);
              const on = currentChapter === c;
              return (
                <g key={i} onClick={() => onSeek(c.start)} className="cursor-pointer">
                  <rect x={x(c.start) + 1} y={yChapters} width={Math.max(1, w - 2)} height={ROW.chapters} rx={4} fill={on ? "#3A2E24" : "#24211E"} stroke={on ? "#D9A458" : "#33302C"} />
                  {w > 50 && (
                    <text x={x(c.start) + 8} y={yChapters + 17} className={cn("text-[11px]", on ? "fill-[#F1C47C] font-semibold" : "fill-stone-300")}>
                      {`${i + 1}. ${c.title}`.slice(0, Math.max(3, Math.floor(w / 6.5)))}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Beats: every story unit, coloured by how it plays */}
            <text x={0} y={yBeats + 19} className="fill-muted-foreground text-[10px]">Story beats</text>
            {map.units.map((u) => {
              const feel = FEEL[u.feel ?? "low_key"];
              const on = current?.id === u.id || hoverUnit?.id === u.id;
              return (
                <rect
                  key={u.id}
                  x={x(u.outerStart) + 0.5}
                  y={yBeats + (on ? 0 : 3)}
                  width={Math.max(1, x(u.outerEnd) - x(u.outerStart) - 1)}
                  height={on ? ROW.beats : ROW.beats - 6}
                  rx={2}
                  fill={feel.color}
                  opacity={focusLane && !lanes.find((l) => l.name === focusLane)?.spans.some((s) => s.unit === u.id) ? 0.25 : on ? 1 : 0.85}
                />
              );
            })}
            {deaths.map((d, i) => (
              <path key={i} d={`M${x(d.time)},${yBeats - 7} l4,4 l-4,4 l-4,-4 Z`} fill="#E5484D">
                <title>{`Death at ${clock(d.time)}: ${d.why}`}</title>
              </path>
            ))}

            {/* Pulse */}
            <text x={0} y={yPulse + 12} className="fill-muted-foreground text-[10px]">Pulse</text>
            <g className="text-[9px]">
              {loud && <><rect x={0} y={yPulse + 22} width={8} height={3} fill="#D9A458" /><text x={12} y={yPulse + 26} className="fill-muted-foreground">Loudness</text></>}
              {pace && <><rect x={0} y={yPulse + 36} width={8} height={3} fill="#FF6A33" /><text x={12} y={yPulse + 40} className="fill-muted-foreground">Cut pace</text></>}
              {speech && <><rect x={0} y={yPulse + 50} width={8} height={3} fill="#A1968B" /><text x={12} y={yPulse + 54} className="fill-muted-foreground">Dialogue</text></>}
            </g>
            {loud && <path d={curvePath(loud, x, yPulse, ROW.pulse, true)} fill="#D9A458" opacity={0.28} stroke="#D9A458" strokeWidth={1} />}
            {speech && <path d={curvePath(speech, x, yPulse, ROW.pulse, false)} fill="none" stroke="#A1968B" strokeWidth={1} strokeDasharray="3 2" opacity={0.8} />}
            {pace && <path d={curvePath(pace, x, yPulse, ROW.pulse, false)} fill="none" stroke="#FF6A33" strokeWidth={1.4} />}
            {highlights.map((m, i) => {
              const v = loud ? loud.values[Math.min(loud.values.length - 1, Math.floor(m.time / loud.binSec))] : 0.6;
              const cy = yPulse + ROW.pulse - v * ROW.pulse;
              const on = i === currentHighlight;
              return (
                <g key={i} onClick={() => onSeek(m.time)} className="cursor-pointer">
                  <circle cx={x(m.time)} cy={cy} r={on ? 9 : 7.5} fill="#141413" stroke={on ? "#FF6A33" : "#ECBC6C"} strokeWidth={on ? 2 : 1.25} />
                  <text x={x(m.time)} y={cy + 3} textAnchor="middle" className="fill-stone-100 text-[9px] font-semibold">{i + 1}</text>
                  <title>{`${clock(m.time)} ${m.why}`}</title>
                </g>
              );
            })}

            {/* Characters */}
            {lanes.map((lane, i) => {
              const ly = yLanes + i * ROW.lane;
              const color = LANE_COLORS[i % LANE_COLORS.length];
              const dim = focusLane && focusLane !== lane.name;
              return (
                <g key={lane.name} opacity={dim ? 0.3 : 1}>
                  <text
                    x={0}
                    y={ly + 14}
                    className="cursor-pointer fill-stone-200 text-[11px] hover:fill-[#F1C47C]"
                    onClick={() => setFocusLane(focusLane === lane.name ? null : lane.name)}
                  >
                    {lane.name.length > 16 ? `${lane.name.slice(0, 15)}…` : lane.name}
                  </text>
                  <text x={LABEL_W - 10} y={ly + 14} textAnchor="end" className="fill-muted-foreground text-[10px] tabular-nums">
                    {Math.round(lane.presence * 100)}%
                  </text>
                  {lane.spans.map((s, k) => (
                    <rect key={k} x={x(s.start) + 0.5} y={ly + 6} width={Math.max(1, x(s.end) - x(s.start) - 1)} height={10} rx={3} fill={color} opacity={0.75} />
                  ))}
                  {lane.mentions.map((t, k) => (
                    <circle key={k} cx={x(t)} cy={ly + 11} r={1.8} fill="#FAF7F2" opacity={0.9} />
                  ))}
                </g>
              );
            })}

            {/* Axis */}
            {ticks.map((t) => (
              <text key={t} x={x(t)} y={yAxis + 13} textAnchor={t === 0 ? "start" : "middle"} className="fill-muted-foreground text-[10px] tabular-nums">
                {clock(t)}
              </text>
            ))}

            {/* Drag selection: snaps to whole units */}
            {drag && pick && (
              <rect x={x(pick.first.outerStart)} y={yChapters - 2} width={x(pick.last.outerEnd) - x(pick.first.outerStart)} height={yAxis - yChapters + 4} fill="#FF6A33" opacity={0.12} stroke="#FF6A33" strokeDasharray="4 3" />
            )}

            {/* Hover and playhead */}
            {hover && !drag && <line x1={hover.x} x2={hover.x} y1={yActs} y2={yAxis} stroke="#FAF7F2" strokeOpacity={0.25} />}
            <line x1={x(currentTime)} x2={x(currentTime)} y1={yActs} y2={yAxis + 4} stroke="#FF6A33" strokeWidth={1.5} />
            <circle cx={x(currentTime)} cy={yAxis + 4} r={4} fill="#FF6A33" />
          </svg>

          {/* Hover card */}
          {hover && hoverUnit && !drag && (
            <div
              className="pointer-events-none absolute top-2 z-10 max-w-[280px] rounded-md border border-border bg-popover px-3 py-2 text-xs shadow-lg"
              style={{ left: Math.min(Math.max(hover.x + 16, 12), width - 290) }}
            >
              <p className="font-semibold">{hoverUnit.title}</p>
              <p className="mt-0.5 text-muted-foreground">
                {clock(hoverUnit.start)} to {clock(hoverUnit.end)}, {FEEL[hoverUnit.feel ?? "low_key"].label.toLowerCase()}
              </p>
              {hoverUnit.summary && <p className="mt-1 leading-relaxed">{hoverUnit.summary}</p>}
            </div>
          )}

          {/* Make a segment from the dragged units */}
          {drag && pick && (
            <div className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-3 rounded-full border border-border bg-popover px-4 py-2 text-xs shadow-lg">
              <span className="max-w-[320px] truncate">
                {pick.first.id === pick.last.id ? pick.first.title : `${pick.first.title} to ${pick.last.title}`}, {clock(pick.end - pick.start)}
              </span>
              <Button
                size="sm"
                className="h-7"
                onClick={() => {
                  onAddSegment(pick.start, pick.end, pick.title);
                  setDrag(null);
                }}
              >
                <Plus className="mr-1 h-3.5 w-3.5" /> Add as segment
              </Button>
              <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setDrag(null)}>
                Cancel
              </button>
            </div>
          )}

          {/* Feel legend */}
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 pl-1 text-[10px] text-muted-foreground">
            {Object.values(FEEL).map((f) => (
              <span key={f.label} className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm" style={{ background: f.color }} />
                {f.label}
              </span>
            ))}
            {deaths.length > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rotate-45 bg-[#E5484D]" /> Death
              </span>
            )}
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[#FAF7F2]" /> Name spoken
            </span>
            <span>Drag across the timeline to make a segment from whole story units.</span>
          </div>
        </div>

        {/* Side: chapters, highlights, characters */}
        <aside className="w-[300px] shrink-0 space-y-5 overflow-y-auto border-l border-border px-4 py-3">
          {chapters.length > 0 && (
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold">Chapters</h3>
              <ol className="space-y-0.5">
                {chapters.map((c, i) => (
                  <li key={i}>
                    <button
                      type="button"
                      onClick={() => onSeek(c.start)}
                      className={cn(
                        "flex w-full gap-2 rounded px-2 py-1 text-left text-xs hover:bg-muted",
                        currentChapter === c && "bg-gold-500/15 text-foreground",
                      )}
                    >
                      <span className="w-4 shrink-0 tabular-nums text-muted-foreground">{i + 1}</span>
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">{c.title}</span>
                        <span className="ml-1.5 tabular-nums text-muted-foreground">{clock(c.start)}</span>
                        {c.summary && <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{c.summary}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {highlights.length > 0 && (
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold">Highlights</h3>
              <ol className="space-y-0.5">
                {highlights.map((m, i) => (
                  <li key={i}>
                    <button
                      type="button"
                      onClick={() => onSeek(m.time)}
                      className={cn(
                        "flex w-full items-baseline gap-2 rounded px-2 py-1 text-left text-xs hover:bg-muted",
                        i === currentHighlight && "bg-brand-500/10",
                      )}
                    >
                      <span className="w-4 shrink-0 tabular-nums font-semibold text-gold">{i + 1}</span>
                      <span className="w-10 shrink-0 tabular-nums text-muted-foreground">{clock(m.time)}</span>
                      <span className="min-w-0 flex-1 leading-snug">{m.why}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {lanes.length > 0 && (
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold">Characters</h3>
              <ul className="space-y-1">
                {lanes.map((lane, i) => (
                  <li key={lane.name} className={cn("rounded px-2 py-1.5", focusLane === lane.name && "bg-muted")}>
                    <button type="button" className="flex w-full items-center gap-2 text-left text-xs" onClick={() => setFocusLane(focusLane === lane.name ? null : lane.name)}>
                      <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: LANE_COLORS[i % LANE_COLORS.length] }} />
                      <span className="min-w-0 flex-1 truncate font-medium">{lane.name}</span>
                      <span className="tabular-nums text-muted-foreground">{Math.round(lane.presence * 100)}%</span>
                    </button>
                    {focusLane === lane.name && (
                      <div className="mt-1.5 space-y-1.5 pl-4">
                        <p className="text-[11px] leading-snug text-muted-foreground">{lane.description}</p>
                        {segments.length > 0 && (
                          <p className="text-[11px] text-muted-foreground">
                            In {segmentsWith(lane, segments)} of {segments.length} segments; the cut keeps{" "}
                            {Math.round(coverage(lane.spans, segments) * 100)}% of their scenes.
                          </p>
                        )}
                        <Button
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() =>
                            onCutAbout(
                              `Make this cut about ${lane.name} (${lane.description}). Follow their story from start to finish, keep the scenes that drive it, and drop what doesn't involve them.`,
                            )
                          }
                        >
                          <Sparkles className="mr-1 h-3.5 w-3.5" /> Make a cut about {lane.name.split(" ")[0]}
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
