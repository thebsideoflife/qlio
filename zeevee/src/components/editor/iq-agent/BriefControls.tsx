/**
 * The three things a cut needs from the producer: where it's going, the
 * longest scene, and how much to keep. Every cut is a microseries cut by the
 * runbook; the keep levels and the suggestion come from the runbook and the
 * Story Map. Anything said in the thread still overrides these.
 *
 * Hydrated from `project.metadata` only (via savedInputs).
 */

import { BRIEF_INSTRUCTIONS_EVENT, BRIEF_INSTRUCTIONS_MAX } from "@/lib/briefEvents";
import { useEffect, useRef, useState } from "react";
import { Monitor, Smartphone } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AgentBrief } from "@/services/agentTypes";
import type { KeepLevel } from "@/services/api";
import type { GenerationMetadata } from "@/store/editorSlice";
import type { StoryContext } from "@/hooks/useStoryContext";

/** The runbook's levels, used until the live runbook loads. */
const FALLBACK_LEVELS: KeepLevel[] = [
  { level: 1, name: "Everything", blurb: "Only credits, recaps and dead air go", min: 0.95, max: 1 },
  { level: 2, name: "Tighten", blurb: "Trims slow entrances, walks and transitions", min: 0.8, max: 0.9 },
  { level: 3, name: "Condense", blurb: "Drops side plots", min: 0.5, max: 0.7 },
  { level: 4, name: "Distill", blurb: "Keeps only what changes the story", min: 0.2, max: 0.4 },
  { level: 5, name: "Re-author", blurb: "Just the main arc, for padded formats", min: 0.05, max: 0.15 },
];

const LONGEST = [60, 90, 120, 150, 180, 240];
const DEFAULT_LONGEST = 180;

export interface BriefControlsProps {
  disabled: boolean;
  savedInputs?: GenerationMetadata | null;
  ctx: StoryContext;
  onPlatformChange?: (platform: string) => void;
  onChange: (brief: AgentBrief) => void;
}

function clock(sec: number): string {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}:${String(s % 60).padStart(2, "0")}`;
}

export function BriefControls({ disabled, savedInputs, ctx, onPlatformChange, onChange }: BriefControlsProps) {
  const [medium, setMedium] = useState<"phone" | "tv">("phone");
  const [longest, setLongest] = useState(DEFAULT_LONGEST);
  /** null: follow the suggestion. */
  const [level, setLevel] = useState<number | null>(null);
  const [userPrompt, setUserPrompt] = useState("");
  const [publishReady, setPublishReady] = useState(false);
  const didHydrateRef = useRef(false);

  // "Make a cut about…" from the Story view fills the notes
  useEffect(() => {
    const onInstructions = (e: Event) => {
      const text = (e as CustomEvent<string>).detail;
      if (typeof text === "string") setUserPrompt(text.slice(0, BRIEF_INSTRUCTIONS_MAX));
    };
    window.addEventListener(BRIEF_INSTRUCTIONS_EVENT, onInstructions);
    return () => window.removeEventListener(BRIEF_INSTRUCTIONS_EVENT, onInstructions);
  }, []);

  // Restore from project.metadata once. Older projects map onto the new questions.
  useEffect(() => {
    if (!savedInputs || didHydrateRef.current) return;
    didHydrateRef.current = true;
    const m = savedInputs.medium ?? (savedInputs.platform === "tv" ? "tv" : "phone");
    setMedium(m);
    onPlatformChange?.(m === "tv" ? "tv" : "mobile");
    if (typeof savedInputs.maxSegmentDuration === "number" && savedInputs.maxSegmentDuration > 0) {
      const nearest = LONGEST.reduce((a, b) => (Math.abs(b - savedInputs.maxSegmentDuration!) < Math.abs(a - savedInputs.maxSegmentDuration!) ? b : a));
      setLongest(nearest);
    }
    if (typeof savedInputs.keepLevel === "number") setLevel(savedInputs.keepLevel);
    else if (typeof savedInputs.targetPercent === "number" && savedInputs.targetPercent > 0) {
      // Old "Retain %" → the level whose range is nearest
      const share = savedInputs.targetPercent / 100;
      const nearest = FALLBACK_LEVELS.reduce((a, b) => (Math.abs((b.min + b.max) / 2 - share) < Math.abs((a.min + a.max) / 2 - share) ? b : a));
      setLevel(nearest.level);
    }
    setUserPrompt(savedInputs.userPrompt?.trim() ?? "");
    setPublishReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedInputs]);

  const map = ctx.story?.status === "ready" ? ctx.story.map : null;
  const levels = ctx.runbook?.settings.keepLevels?.length ? ctx.runbook.settings.keepLevels : FALLBACK_LEVELS;
  // A series or title runbook that fixes the level wins over the Story Map's guess (as on the server)
  const runbookLevel = typeof ctx.runbook?.settings.defaultLevel === "number" ? ctx.runbook.settings.defaultLevel : null;
  const suggestedLevel = runbookLevel ?? map?.keepLevel?.level ?? (ctx.kind ? ctx.runbook?.settings.suggestedLevel?.[ctx.kind] : undefined) ?? 2;
  const suggestedWhy = runbookLevel
    ? "set by this title's runbook"
    : map?.keepLevel?.why ?? (ctx.kind ? `usual for a ${ctx.kind === "tv" ? "TV episode" : ctx.kind === "movie" ? "feature film" : ctx.kind}` : null);
  const chosen = level ?? suggestedLevel;
  const current = levels.find((l) => l.level === chosen) ?? levels[1];

  useEffect(() => {
    if (!publishReady) return;
    onChange({
      format: "microseries",
      assetType: ctx.kind === "movie" ? "movie" : ctx.kind === "tv" ? "tv" : "other",
      platform: medium === "tv" ? "tv" : "mobile",
      medium,
      keepLevel: level,
      targetPercent: null,
      minSegmentDuration: null,
      maxSegmentDuration: longest,
      userPrompt: userPrompt.trim() || undefined,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publishReady, medium, longest, level, userPrompt, ctx.kind]);

  const duration = map?.duration ?? null;
  const estimate = (() => {
    if (!duration) return null;
    const kept = duration * ((current.min + current.max) / 2);
    const aim = Math.min(ctx.runbook?.settings.scene.aim ?? 120, longest * 0.75);
    const scenes = Math.max(1, Math.round(kept / aim));
    return `About ${scenes} scene${scenes === 1 ? "" : "s"}, ${clock(kept)} in all`;
  })();

  return (
    <section className={cn("space-y-5", disabled && "pointer-events-none opacity-60")}>
      <Question label="Where is it going?">
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              { value: "phone", label: "Phone", sub: "Vertical 9:16", icon: Smartphone },
              { value: "tv", label: "TV", sub: "Horizontal 16:9", icon: Monitor },
            ] as const
          ).map((o) => (
            <button
              key={o.value}
              type="button"
              aria-pressed={medium === o.value}
              onClick={() => {
                setMedium(o.value);
                onPlatformChange?.(o.value === "tv" ? "tv" : "mobile");
              }}
              className={cn(
                "flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
                medium === o.value ? "border-brand-500 bg-brand-500/10" : "border-border hover:border-brand-400",
              )}
            >
              <o.icon className={cn("h-5 w-5 shrink-0", medium === o.value ? "text-brand-600 dark:text-brand-300" : "text-muted-foreground")} />
              <span>
                <span className="block text-sm font-medium">{o.label}</span>
                <span className="block text-[11px] text-muted-foreground">{o.sub}</span>
              </span>
            </button>
          ))}
        </div>
      </Question>

      <Question label="Longest scene" hint="Scenes 1–3 run shorter to hook viewers.">
        <div className="flex flex-wrap gap-1.5">
          {LONGEST.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={longest === s}
              onClick={() => setLongest(s)}
              className={cn(
                "rounded-full border px-3 py-1 text-sm tabular-nums transition-colors",
                longest === s ? "border-brand-500 bg-brand-500/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {`${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`}
            </button>
          ))}
        </div>
      </Question>

      <Question label="How much to keep">
        <div className="space-y-1">
          {levels.map((l) => {
            const on = l.level === chosen;
            return (
              <button
                key={l.level}
                type="button"
                aria-pressed={on}
                onClick={() => setLevel(l.level === suggestedLevel ? null : l.level)}
                className={cn(
                  "flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors",
                  on ? "border-brand-500 bg-brand-500/10" : "border-transparent hover:bg-muted",
                )}
              >
                <span className={cn("mt-1 h-3 w-3 shrink-0 rounded-full border-2", on ? "border-brand-500 bg-brand-500" : "border-muted-foreground/50")} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="text-sm font-medium">{l.name}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {Math.round(l.min * 100)}–{Math.round(l.max * 100)}%
                    </span>
                    {l.level === suggestedLevel && <span className="rounded bg-gold-500/20 px-1.5 text-[10px] font-medium text-gold-700 dark:text-gold-300">Suggested</span>}
                  </span>
                  <span className="block text-xs text-muted-foreground">{l.blurb}</span>
                </span>
              </button>
            );
          })}
        </div>
        {chosen === suggestedLevel && suggestedWhy && <p className="text-xs text-muted-foreground">Suggested because: {suggestedWhy}</p>}
        {estimate && <p className="text-sm">{estimate}</p>}
      </Question>

      <Question label="Notes" hint="Optional. Anything Qlio Studio should know.">
        <textarea
          value={userPrompt}
          onChange={(e) => setUserPrompt(e.target.value.slice(0, BRIEF_INSTRUCTIONS_MAX))}
          onKeyDown={(e) => e.stopPropagation()}
          placeholder="e.g. Keep the Mara and Elias thread; drop the subplot."
          className="h-20 w-full resize-y rounded-lg border border-border bg-card px-3 py-2.5 text-sm placeholder:text-muted-foreground/50 focus:border-brand-400 focus:outline-none"
        />
      </Question>
    </section>
  );
}

function Question({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold">{label}</p>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
