import { useSelector } from "react-redux";
import type { RootState } from "@/store/store";
import { type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, PanelRight, Plus, Sparkles, X as CloseIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { StoryMapSection } from "@/components/editor/iq-agent/StoryMapSection";
import { getAsset, getStoryMap, type StoryMap, type StoryMapResponse, type StoryUnit } from "@/services/api";
import {
  characterLanes,
  coverage,
  indexBreakdown,
  cutPaceCurve,
  loudnessCurve,
  segmentsWith,
  speechCurve,
  unitAt,
  unitsForRange,
  type CharacterLane,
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

const LABEL_W = 176;
const PAD_R = 16;

/** Layers the viewer can switch on and off. */
const LAYERS = [
  { key: "acts", label: "Acts" },
  { key: "chapters", label: "Chapters" },
  { key: "beats", label: "Story beats" },
  { key: "moments", label: "Highlights" },
  { key: "pulse", label: "Pulse" },
  { key: "characters", label: "Characters" },
  { key: "cut", label: "The cut" },
] as const;
type LayerKey = (typeof LAYERS)[number]["key"];
const PULSE_LINES = [
  { key: "loudness", label: "Loudness", color: "#D9A458" },
  { key: "pace", label: "Cut pace", color: "#FF6A33" },
  { key: "speech", label: "Dialogue", color: "#A1968B" },
] as const;
type PulseKey = (typeof PULSE_LINES)[number]["key"];
interface ViewPrefs {
  layers: Record<LayerKey, boolean>;
  pulse: Record<PulseKey, boolean>;
  names: boolean;
  allCharacters: boolean;
  panel: boolean;
}
const SIMPLE: ViewPrefs = {
  layers: { acts: false, chapters: true, beats: true, moments: true, pulse: true, characters: true, cut: true },
  pulse: { loudness: true, pace: false, speech: false },
  names: false,
  allCharacters: false,
  panel: true,
};
const EVERYTHING: ViewPrefs = {
  layers: { acts: true, chapters: true, beats: true, moments: true, pulse: true, characters: true, cut: true },
  pulse: { loudness: true, pace: true, speech: true },
  names: true,
  allCharacters: true,
  panel: true,
};
const TOP_CHARACTERS = 5;
const PREFS_KEY = "qlio.storyView.prefs";

function readPrefs(): ViewPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") as Partial<ViewPrefs> | null;
    if (!raw) return SIMPLE;
    return {
      ...SIMPLE,
      ...raw,
      layers: { ...SIMPLE.layers, ...(raw.layers ?? {}) },
      pulse: { ...SIMPLE.pulse, ...(raw.pulse ?? {}) },
    };
  } catch {
    return SIMPLE;
  }
}
function samePrefs(a: ViewPrefs, b: ViewPrefs): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function clock(t: number): string {
  const s = Math.max(0, Math.round(t));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** Inner size of an element that may mount later (a callback ref, so it attaches whenever it appears). */
function useSize<T extends HTMLElement>() {
  const [el, setElState] = useState<T | null>(null);
  const [size, setSize] = useState({ width: 800, height: 600 });
  // Measure on mount too: ResizeObserver only reports on a rendered frame, which a hidden tab never gets.
  const setEl = useCallback((node: T | null) => {
    setElState(node);
    if (node) {
      const cs = getComputedStyle(node);
      const w = node.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const h = node.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      if (w > 0) setSize({ width: Math.max(320, w), height: Math.max(200, h) });
    }
  }, []);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([entry]) =>
      setSize({ width: Math.max(320, entry.contentRect.width), height: Math.max(200, entry.contentRect.height) }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, size] as const;
}

function Chip({ on, onClick, children, color }: { on: boolean; onClick: () => void; children: ReactNode; color?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors",
        on ? "border-brand-500 bg-brand-500/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
      )}
    >
      {color && <span className="h-2.5 w-2.5 rounded-sm" style={{ background: color, opacity: on ? 1 : 0.35 }} />}
      {children}
    </button>
  );
}

function curvePath(curve: Curve, x: (t: number) => number, top: number, height: number, area: boolean): string {
  const pts = curve.values.map((v, i) => [x((i + 0.5) * curve.binSec), top + height - v * height] as const);
  if (!pts.length) return "";
  const line = pts.map(([px, py], i) => `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`).join("");
  return area ? `${line}L${pts[pts.length - 1][0].toFixed(1)},${top + height}L${pts[0][0].toFixed(1)},${top + height}Z` : line;
}

/**
 * The whole story on one full-screen timeline: acts and chapters, every story
 * unit by how it plays, highlights, the pulse (loudness, cut pace, speech),
 * and who is in it. Each layer can be switched off; "Simple" is the default.
 * Click to seek, drag to make a segment from whole story units, pick a
 * character to start a cut about them. Esc closes.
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
  // "Narrative IQ: Avatar 2009": the identified title and year, else the cleaned-up file name
  const fileName = useSelector((s: RootState) => s.editor.assetName);
  const [identified, setIdentified] = useState<string | null>(null);
  useEffect(() => {
    if (!assetId) return;
    let alive = true;
    getAsset(assetId)
      .then((a: { posterIdentified?: { name?: string | null; year?: string | null; confidence?: string } | null }) => {
        const p = a?.posterIdentified;
        if (alive && p?.name && p.confidence !== "low") setIdentified(p.year ? `${p.name} ${p.year}` : p.name);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [assetId]);
  const titleName =
    identified ??
    fileName
      .replace(/\.[a-z0-9]{2,4}$/i, "")
      .replace(/[_]+/g, " ")
      .replace(/\b(\d{3,4}p|\d+(\.\d+)?\s?[GM]B|hd|uhd|4k|h\.?26[45]|x26[45])\b/gi, "")
      .replace(/\s{2,}/g, " ")
      .trim();
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const [focusLane, setFocusLane] = useState<string | null>(null);
  const [prefs, setPrefsState] = useState<ViewPrefs>(readPrefs);
  const [tab, setTab] = useState<"chapters" | "highlights" | "characters" | "units">("chapters");
  const [wrapRef, size] = useSize<HTMLDivElement>();
  const width = size.width;
  const dragStart = useRef<{ x: number; t: number } | null>(null);

  const setPrefs = (next: ViewPrefs) => {
    setPrefsState(next);
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      // Storage can be unavailable; the view still works for this visit
    }
  };
  const toggleLayer = (k: LayerKey) => setPrefs({ ...prefs, layers: { ...prefs.layers, [k]: !prefs.layers[k] } });
  const togglePulse = (k: PulseKey) => setPrefs({ ...prefs, pulse: { ...prefs.pulse, [k]: !prefs.pulse[k] } });
  const L = prefs.layers;

  useEffect(() => {
    if (!assetId) return;
    let alive = true;
    getStoryMap(assetId)
      .then((r) => alive && setData(r))
      .catch(() => alive && setData({ status: "failed", error: "Couldn't load the story.", updatedAt: null, map: null }));
    return () => {
      alive = false;
    };
  }, [assetId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (drag) setDrag(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drag, onClose]);

  const map: StoryMap | null = data?.status === "ready" ? data.map : null;
  const duration = map?.duration ?? 1;
  const plotW = Math.max(100, width - LABEL_W - PAD_R);
  const x = (t: number) => LABEL_W + (t / duration) * plotW;
  const tAt = (px: number) => Math.max(0, Math.min(duration, ((px - LABEL_W) / plotW) * duration));

  const allLanes = useMemo(() => (map ? characterLanes(map, 8, data?.cast?.members ?? null) : []), [map, data]);
  const lanes = prefs.allCharacters ? allLanes : allLanes.slice(0, TOP_CHARACTERS);
  const loud = useMemo(() => (map ? loudnessCurve(data?.shots?.loudness ?? [], map.duration) : null), [map, data]);
  const pace = useMemo(() => (map ? cutPaceCurve(data?.shots?.cuts ?? [], map.duration) : null), [map, data]);
  const speech = useMemo(() => (map ? speechCurve(map) : null), [map]);
  const curves = { loudness: loud, pace, speech };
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
  const showCut = L.cut && segments.length > 0;
  const preset = samePrefs(prefs, SIMPLE) ? "simple" : samePrefs(prefs, EVERYTHING) ? "everything" : null;

  if (!assetId) return null;

  const shell = (body: ReactNode) => <div className="fixed inset-0 z-50 flex flex-col bg-background text-foreground">{body}</div>;

  if (!map) {
    return shell(
      <div className="flex h-full items-center justify-center gap-3 text-base text-muted-foreground">
        {data?.status === "building" || !data ? <Loader2 className="h-5 w-5 animate-spin" /> : null}
        {data?.status === "building"
          ? "Reading the story…"
          : data?.status === "failed"
            ? data.error ?? "The story couldn't be read."
            : data?.status === "none"
              ? "The story hasn't been read yet. Read it from Qlio Studio."
              : "Loading the story…"}
        <Button variant="ghost" onClick={onClose} className="ml-2">
          Back to Studio
        </Button>
      </div>,
    );
  }

  // Row layout: fixed rows first, then the pulse takes the room that's left
  const GAP = 14;
  // Lanes grow a line when we know who plays the characters
  const withActors = lanes.some((l) => l.performer);
  const ROW = { acts: 22, chapters: 34, beats: 34, moments: 30, lane: withActors ? 38 : 28, axis: 24 };
  const pulseOn = L.pulse && PULSE_LINES.some((p) => prefs.pulse[p.key] && curves[p.key]);
  const fixed =
    12 +
    (L.acts ? ROW.acts + 6 : 0) +
    (L.chapters ? ROW.chapters + GAP : 0) +
    (L.beats ? ROW.beats + GAP : 0) +
    (L.moments ? ROW.moments + GAP : 0) +
    (L.characters ? lanes.length * ROW.lane + GAP + (allLanes.length > TOP_CHARACTERS ? 22 : 0) : 0) +
    ROW.axis;
  const pulseH = pulseOn ? Math.max(90, Math.min(200, size.height - fixed - GAP - 16)) : 0;

  let y = 12;
  const yActs = y;
  if (L.acts) y += ROW.acts + 6;
  const yChapters = y;
  if (L.chapters) y += ROW.chapters + GAP;
  const yBeats = y;
  if (L.beats) y += ROW.beats + GAP;
  const yMoments = y;
  if (L.moments) y += ROW.moments + GAP;
  const yPulse = y;
  if (pulseOn) y += pulseH + GAP;
  const yLanes = y;
  if (L.characters) y += lanes.length * ROW.lane + (allLanes.length > TOP_CHARACTERS ? 22 : 0) + GAP;
  const yAxis = y;
  const height = y + ROW.axis;
  const top = Math.min(yActs, yChapters);
  const step = duration > 5400 ? 900 : duration > 1800 ? 600 : duration > 600 ? 300 : 60;
  const ticks = Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => i * step).filter((t) => t <= duration);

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
  // Highlights and deaths share a row: nudge markers apart so none overlap (clicks still seek to the real time)
  const markerX = new Map<(typeof moments)[number], number>();
  {
    let prev = -Infinity;
    for (const m of moments) {
      const px = Math.max(x(m.time), prev + 24);
      markerX.set(m, px);
      prev = px;
    }
  }
  const mx = (m: (typeof moments)[number]) => markerX.get(m) ?? x(m.time);
  const rowLabel = (yy: number, text: string) => (
    <text x={0} y={yy} className="fill-muted-foreground text-[13px]">
      {text}
    </text>
  );

  return shell(
    <>
      <header className="flex items-start justify-between gap-6 border-b border-border px-6 py-4">
        <div className="min-w-0 space-y-1">
          <h2 className="text-lg font-semibold">Narrative IQ{titleName ? `: ${titleName}` : ""}</h2>
          {map.logline && <p className="max-w-4xl text-sm leading-snug text-muted-foreground">{map.logline}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="ghost" onClick={() => setPrefs({ ...prefs, panel: !prefs.panel })} aria-pressed={prefs.panel}>
            <PanelRight className="mr-1.5 h-4 w-4" />
            {prefs.panel ? "Hide details" : "Show details"}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            <CloseIcon className="mr-1.5 h-4 w-4" />
            Back to Studio
          </Button>
        </div>
      </header>

      {/* What to show */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-6 py-2.5">
        <div className="mr-2 inline-flex rounded-full border border-border p-0.5 text-[13px]">
          {(["simple", "everything"] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setPrefs({ ...(k === "simple" ? SIMPLE : EVERYTHING), panel: prefs.panel })}
              className={cn(
                "rounded-full px-3 py-1",
                preset === k ? "bg-gold-500/20 text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {k === "simple" ? "Simple" : "Everything"}
            </button>
          ))}
        </div>
        {LAYERS.filter((l) => l.key !== "cut" || segments.length > 0).map((l) => (
          <Chip key={l.key} on={L[l.key]} onClick={() => toggleLayer(l.key)}>
            {l.key === "cut" ? `The cut (${segments.length}, ${clock(cutRuntime)})` : l.label}
          </Chip>
        ))}
        {L.pulse && (
          <>
            <span className="mx-1 h-5 w-px bg-border" />
            {PULSE_LINES.filter((p) => curves[p.key]).map((p) => (
              <Chip key={p.key} on={prefs.pulse[p.key]} onClick={() => togglePulse(p.key)} color={p.color}>
                {p.label}
              </Chip>
            ))}
          </>
        )}
        {L.characters && (
          <>
            <span className="mx-1 h-5 w-px bg-border" />
            <Chip on={prefs.names} onClick={() => setPrefs({ ...prefs, names: !prefs.names })}>
              Names spoken
            </Chip>
          </>
        )}
      </div>

      <div className="flex min-h-0 flex-1">
        {/* Lanes */}
        <div ref={wrapRef} className="relative min-w-0 flex-1 overflow-y-auto px-6 py-3">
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
                <rect key={i} x={x(s.start)} y={top} width={Math.max(1, x(s.end) - x(s.start))} height={yAxis - top} fill="#D9A458" opacity={0.12} />
              ))}

            {/* Acts: a label row and faint dividers */}
            {L.acts && (
              <>
                {rowLabel(yActs + 15, "Acts")}
                {acts.map((a, i) => (
                  <g key={i}>
                    {i > 0 && <line x1={x(a.start)} x2={x(a.start)} y1={yActs} y2={yAxis} stroke="#FAF7F2" strokeOpacity={0.12} strokeDasharray="4 4" />}
                    <text x={x(a.start) + 6} y={yActs + 15} className="fill-stone-300 text-[13px] font-semibold">
                      {a.title.slice(0, Math.max(3, Math.floor((x(a.end) - x(a.start)) / 7.5)))}
                    </text>
                  </g>
                ))}
              </>
            )}

            {/* Chapters */}
            {L.chapters && (
              <>
                {rowLabel(yChapters + 22, "Chapters")}
                {chapters.map((c, i) => {
                  const w = x(c.end) - x(c.start);
                  const on = currentChapter === c;
                  return (
                    <g key={i} onClick={() => onSeek(c.start)} className="cursor-pointer">
                      <title>{`${i + 1}. ${c.title} (${clock(c.start)})`}</title>
                      <rect x={x(c.start) + 1} y={yChapters} width={Math.max(1, w - 2)} height={ROW.chapters} rx={5} fill={on ? "#3A2E24" : "#24211E"} stroke={on ? "#D9A458" : "#33302C"} />
                      {w > 34 && (
                        <text x={x(c.start) + 10} y={yChapters + 22} className={cn("text-[13px]", on ? "fill-[#F1C47C] font-semibold" : "fill-stone-200")}>
                          {(w > 90 ? `${i + 1}. ${c.title}` : `${i + 1}`).slice(0, Math.max(1, Math.floor((w - 14) / 7.5)))}
                        </text>
                      )}
                    </g>
                  );
                })}
              </>
            )}

            {/* Beats: every story unit, coloured by how it plays */}
            {L.beats && (
              <>
                {rowLabel(yBeats + 22, "Story beats")}
                {map.units.map((u) => {
                  const feel = FEEL[u.feel ?? "low_key"];
                  const on = current?.id === u.id || hoverUnit?.id === u.id;
                  const out = focusLane && !allLanes.find((l) => l.name === focusLane)?.spans.some((s) => s.unit === u.id);
                  return (
                    <rect
                      key={u.id}
                      x={x(u.outerStart) + 0.5}
                      y={yBeats + (on ? 0 : 4)}
                      width={Math.max(1, x(u.outerEnd) - x(u.outerStart) - 1.5)}
                      height={on ? ROW.beats : ROW.beats - 8}
                      rx={3}
                      fill={feel.color}
                      opacity={out ? 0.2 : on ? 1 : 0.8}
                    />
                  );
                })}
              </>
            )}

            {/* Highlights and deaths on their own row */}
            {L.moments && (
              <>
                {rowLabel(yMoments + 20, "Highlights")}
                <line x1={LABEL_W} x2={LABEL_W + plotW} y1={yMoments + 15} y2={yMoments + 15} stroke="#FAF7F2" strokeOpacity={0.08} />
                {highlights.map((m, i) => {
                  const on = i === currentHighlight;
                  return (
                    <g key={`h${i}`} onClick={() => onSeek(m.time)} className="cursor-pointer">
                      <circle
                        cx={mx(m)}
                        cy={yMoments + 15}
                        r={on ? 12 : 10.5}
                        fill={m.storyPoint ? "#6E4A20" : "#141413"}
                        stroke={on ? "#FF6A33" : m.storyPoint ? "#F6DDB0" : "#ECBC6C"}
                        strokeWidth={on ? 2.5 : m.storyPoint ? 2.25 : 1.5}
                      />
                      <text x={mx(m)} y={yMoments + 19.5} textAnchor="middle" className="pointer-events-none fill-stone-100 text-[11.5px] font-semibold">
                        {i + 1}
                      </text>
                      <title>{`${clock(m.time)}${m.storyPoint ? " · Story point (a cut keeps it)" : ""} · ${m.why}`}</title>
                    </g>
                  );
                })}
                {deaths.map((d, i) => (
                  <g key={`d${i}`} onClick={() => onSeek(d.time)} className="cursor-pointer">
                    <path d={`M${mx(d)},${yMoments + 5} l10,10 l-10,10 l-10,-10 Z`} fill="#E5484D" stroke="#141413" strokeWidth={1.5} />
                    <title>{`Death at ${clock(d.time)}: ${d.why}`}</title>
                  </g>
                ))}
              </>
            )}

            {/* Pulse */}
            {pulseOn && (
              <>
                {rowLabel(yPulse + 16, "Pulse")}
                <line x1={LABEL_W} x2={LABEL_W + plotW} y1={yPulse + pulseH} y2={yPulse + pulseH} stroke="#FAF7F2" strokeOpacity={0.1} />
                {prefs.pulse.loudness && loud && (
                  <path d={curvePath(loud, x, yPulse, pulseH, true)} fill="#D9A458" opacity={0.3} stroke="#D9A458" strokeWidth={1.25} />
                )}
                {prefs.pulse.speech && speech && (
                  <path d={curvePath(speech, x, yPulse, pulseH, false)} fill="none" stroke="#A1968B" strokeWidth={1.5} strokeDasharray="4 3" />
                )}
                {prefs.pulse.pace && pace && <path d={curvePath(pace, x, yPulse, pulseH, false)} fill="none" stroke="#FF6A33" strokeWidth={1.75} />}
              </>
            )}

            {/* Characters */}
            {L.characters && lanes.length > 0 && (
              <text x={LABEL_W - 12} y={yLanes - 2} textAnchor="end" className="fill-muted-foreground text-[10px]">
                <title>Character index: importance, screen time and fame, 0–100</title>
                Index
              </text>
            )}
            {L.characters &&
              lanes.map((lane, i) => {
                const ly = yLanes + i * ROW.lane;
                const color = LANE_COLORS[i % LANE_COLORS.length];
                const dim = focusLane && focusLane !== lane.name;
                return (
                  <g key={lane.name} opacity={dim ? 0.25 : 1}>
                    <text
                      x={0}
                      y={ly + (withActors ? 15 : 18)}
                      className="cursor-pointer fill-stone-200 text-[13px] hover:fill-[#F1C47C]"
                      onClick={() => setFocusLane(focusLane === lane.name ? null : lane.name)}
                    >
                      <title>{`${lane.name}${lane.performer ? ` (${lane.performer})` : ""}. ${indexBreakdown(lane)}. Click to focus.`}</title>
                      {clip(shortName(lane.name), 17)}
                    </text>
                    {lane.performer && (
                      <text x={0} y={ly + 30} className="pointer-events-none fill-muted-foreground text-[11px]">
                        {clip(lane.performer, 19)}
                      </text>
                    )}
                    <text x={LABEL_W - 12} y={ly + (withActors ? 15 : 18)} textAnchor="end" className="fill-muted-foreground text-[12px] tabular-nums">
                      <title>{indexBreakdown(lane)}</title>
                      {lane.index}
                    </text>
                    {lane.spans.map((s, k) => (
                      <rect key={k} x={x(s.start) + 0.5} y={ly + (ROW.lane - 14) / 2} width={Math.max(1, x(s.end) - x(s.start) - 1)} height={14} rx={4} fill={color} opacity={0.8} />
                    ))}
                    {prefs.names &&
                      lane.mentions.map((t, k) => <circle key={k} cx={x(t)} cy={ly + ROW.lane / 2} r={2.2} fill="#FAF7F2" opacity={0.9} />)}
                  </g>
                );
              })}
            {L.characters && allLanes.length > TOP_CHARACTERS && (
              <text
                x={0}
                y={yLanes + lanes.length * ROW.lane + 16}
                className="cursor-pointer fill-[#F1C47C] text-[12px] hover:underline"
                onClick={() => setPrefs({ ...prefs, allCharacters: !prefs.allCharacters })}
              >
                {prefs.allCharacters ? "Show top 5" : `Show all ${allLanes.length}`}
              </text>
            )}

            {/* Axis */}
            {ticks.map((t) => (
              <text key={t} x={x(t)} y={yAxis + 16} textAnchor={t === 0 ? "start" : "middle"} className="fill-muted-foreground text-[12px] tabular-nums">
                {clock(t)}
              </text>
            ))}

            {/* Drag selection: snaps to whole units */}
            {drag && pick && (
              <rect x={x(pick.first.outerStart)} y={top - 2} width={x(pick.last.outerEnd) - x(pick.first.outerStart)} height={yAxis - top + 4} fill="#FF6A33" opacity={0.12} stroke="#FF6A33" strokeDasharray="4 3" />
            )}

            {/* Hover and playhead */}
            {hover && !drag && <line x1={hover.x} x2={hover.x} y1={top} y2={yAxis} stroke="#FAF7F2" strokeOpacity={0.3} />}
            <line x1={x(currentTime)} x2={x(currentTime)} y1={top} y2={yAxis + 4} stroke="#FF6A33" strokeWidth={2} />
            <circle cx={x(currentTime)} cy={yAxis + 4} r={5} fill="#FF6A33" />
          </svg>

          {/* Hover card */}
          {hover && hoverUnit && !drag && (
            <div
              className="pointer-events-none absolute top-3 z-10 max-w-[340px] rounded-lg border border-border bg-popover px-4 py-3 text-sm shadow-lg"
              style={{ left: Math.min(Math.max(hover.x + 40, 12), width - 330) }}
            >
              <p className="font-semibold">{hoverUnit.title}</p>
              <p className="mt-0.5 text-muted-foreground">
                {clock(hoverUnit.start)} to {clock(hoverUnit.end)}, {FEEL[hoverUnit.feel ?? "low_key"].label.toLowerCase()}
              </p>
              {hoverUnit.summary && <p className="mt-1.5 leading-relaxed">{hoverUnit.summary}</p>}
            </div>
          )}

          {/* Make a segment from the dragged units */}
          {drag && pick && (
            <div className="fixed bottom-6 left-1/2 z-10 flex -translate-x-1/2 items-center gap-3 rounded-full border border-border bg-popover px-5 py-2.5 text-sm shadow-lg">
              <span className="max-w-[420px] truncate">
                {pick.first.id === pick.last.id ? pick.first.title : `${pick.first.title} to ${pick.last.title}`}, {clock(pick.end - pick.start)}
              </span>
              <Button
                size="sm"
                onClick={() => {
                  onAddSegment(pick.start, pick.end, pick.title);
                  setDrag(null);
                }}
              >
                <Plus className="mr-1 h-4 w-4" /> Add as segment
              </Button>
              <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setDrag(null)}>
                Cancel
              </button>
            </div>
          )}

          {/* Key: only for what's on screen */}
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13px] text-muted-foreground">
            {L.beats &&
              Object.values(FEEL).map((f) => (
                <span key={f.label} className="inline-flex items-center gap-1.5">
                  <span className="h-3 w-3 rounded-sm" style={{ background: f.color }} />
                  {f.label}
                </span>
              ))}
            {L.moments && highlights.some((m) => m.storyPoint) && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded-full border-2 border-[#F6DDB0] bg-[#6E4A20]" /> Story point
              </span>
            )}
            {L.moments && deaths.length > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rotate-45 bg-[#E5484D]" /> Death
              </span>
            )}
            {L.characters && prefs.names && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#FAF7F2]" /> Name spoken
              </span>
            )}
            <span>Click to jump there. Drag across to make a segment from whole story units. Esc to go back.</span>
          </div>
        </div>

        {/* Details: one list at a time */}
        {prefs.panel && (
          <aside className="flex w-[360px] shrink-0 flex-col border-l border-border">
            <div className="flex gap-1 border-b border-border px-3 py-2">
              {(
                [
                  ["chapters", `Chapters (${chapters.length})`],
                  ["highlights", `Highlights (${highlights.length})`],
                  ["characters", `People (${allLanes.length})`],
                  ["units", "Edit"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setTab(k)}
                  className={cn(
                    "rounded-md px-2.5 py-1.5 text-[13px]",
                    tab === k ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
              {tab === "chapters" && (
                <ol className="space-y-1">
                  {chapters.map((c, i) => (
                    <li key={i}>
                      <button
                        type="button"
                        onClick={() => onSeek(c.start)}
                        className={cn("flex w-full gap-3 rounded-md px-2.5 py-2 text-left hover:bg-muted", currentChapter === c && "bg-gold-500/15")}
                      >
                        <span className="w-5 shrink-0 text-sm tabular-nums text-muted-foreground">{i + 1}</span>
                        <span className="min-w-0 flex-1">
                          <span className="text-sm font-medium">{c.title}</span>
                          <span className="ml-2 text-xs tabular-nums text-muted-foreground">{clock(c.start)}</span>
                          {c.summary && <span className="mt-1 block text-[13px] leading-snug text-muted-foreground">{c.summary}</span>}
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
              )}

              {tab === "units" && (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">Correct the story beats: rename, merge with the next, or split. Every cut starts from these.</p>
                  <StoryMapSection assetId={assetId} disabled={false} onSeek={onSeek} />
                </div>
              )}

              {tab === "highlights" && (
                <ol className="space-y-1">
                  {highlights.map((m, i) => (
                    <li key={i}>
                      <button
                        type="button"
                        onClick={() => onSeek(m.time)}
                        className={cn("flex w-full items-baseline gap-3 rounded-md px-2.5 py-2 text-left hover:bg-muted", i === currentHighlight && "bg-brand-500/10")}
                      >
                        <span className="w-5 shrink-0 text-sm font-semibold tabular-nums text-gold">{i + 1}</span>
                        <span className="w-12 shrink-0 text-xs tabular-nums text-muted-foreground">{clock(m.time)}</span>
                        <span className="min-w-0 flex-1 text-[13px] leading-snug">{m.why}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              )}

              {tab === "characters" && (
                <ul className="space-y-1">
                  {allLanes.map((lane, i) => (
                    <li key={lane.name} className={cn("rounded-md px-2.5 py-2", focusLane === lane.name && "bg-muted")}>
                      <button type="button" className="flex w-full items-center gap-2.5 text-left" onClick={() => setFocusLane(focusLane === lane.name ? null : lane.name)}>
                        <span className="h-3 w-3 shrink-0 rounded-sm" style={{ background: LANE_COLORS[i % LANE_COLORS.length] }} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{shortName(lane.name)}</span>
                          {lane.performer && <span className="block truncate text-xs text-muted-foreground">{lane.performer}</span>}
                        </span>
                        <span className="text-xs tabular-nums text-muted-foreground" title={indexBreakdown(lane)}>
                          {lane.index}
                        </span>
                      </button>
                      {focusLane === lane.name && (
                        <div className="mt-2 space-y-2 pl-5">
                          {lane.name.includes("/") && <p className="text-[13px] text-muted-foreground">Also: {lane.name.split("/").slice(1).map((n) => n.trim()).join(", ")}</p>}
                          <IndexBars lane={lane} />
                          <p className="text-[13px] leading-snug text-muted-foreground">{lane.description}</p>
                          {segments.length > 0 && (
                            <p className="text-[13px] text-muted-foreground">
                              In {segmentsWith(lane, segments)} of {segments.length} segments; the cut keeps{" "}
                              {Math.round(coverage(lane.spans, segments) * 100)}% of their scenes.
                            </p>
                          )}
                          <Button
                            size="sm"
                            onClick={() =>
                              onCutAbout(
                                `Make this cut about ${lane.name} (${lane.description}). Follow their story from start to finish, keep the scenes that drive it, and drop what doesn't involve them.`,
                              )
                            }
                          >
                            <Sparkles className="mr-1.5 h-4 w-4" /> Make a cut about {lane.name.split(" ")[0]}
                          </Button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </aside>
        )}
      </div>
    </>,
  );
}

/** The three inputs of the character index, as small bars. */
function IndexBars({ lane }: { lane: CharacterLane }) {
  const rows: Array<[string, number | null]> = [
    ["Importance", lane.importance],
    ["Screen time", lane.screen],
    ["Fame", lane.fame],
  ];
  return (
    <div className="space-y-1">
      {rows.map(([label, v]) => (
        <div key={label} className="flex items-center gap-2 text-[12px]">
          <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
          <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
            {v !== null && <span className="block h-full rounded-full bg-gold-500" style={{ width: `${v}%` }} />}
          </span>
          <span className="w-7 shrink-0 text-right tabular-nums">{v === null ? "–" : v}</span>
        </div>
      ))}
      {lane.fame === null && <p className="text-[11px] text-muted-foreground">No matched performer, so fame isn't counted.</p>}
    </div>
  );
}

/** "Peter Joshua / Alexander Dyle / Adam Canfield" → "Peter Joshua"; the rest shows on hover and in People. */
function shortName(name: string): string {
  return name.split("/")[0].trim() || name;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
