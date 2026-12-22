/**
 * The first thing in the IQ rail: what we found in the title before anyone
 * picks a setting. What it is (detected, or one question), the logline, the
 * story at a glance, and the way into the full-screen Story view.
 */
import { BookOpen, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { KIND_LABEL, type StoryContext, type TitleKind } from "@/hooks/useStoryContext";
import type { StoryMap } from "@/services/api";

const FEEL_COLOR: Record<string, string> = {
  warm: "#ECBC6C",
  funny: "#F6DDB0",
  tense: "#FF6A33",
  provocative: "#C2557A",
  dark: "#7A2E22",
  low_key: "#57534E",
};

const ASKABLE: TitleKind[] = ["movie", "tv", "documentary", "social"];

function clock(t: number): string {
  const s = Math.max(0, Math.round(t));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, "0")}` : `${m}:${String(s % 60).padStart(2, "0")}`;
}

function Strip({ map }: { map: StoryMap }) {
  const d = map.duration || 1;
  return (
    <svg viewBox="0 0 1000 24" preserveAspectRatio="none" className="block h-6 w-full overflow-hidden rounded" aria-hidden>
      {map.units.map((u) => (
        <rect
          key={u.id}
          x={(u.outerStart / d) * 1000}
          y={0}
          width={Math.max(1, ((u.outerEnd - u.outerStart) / d) * 1000 - 2)}
          height={24}
          fill={FEEL_COLOR[u.feel ?? "low_key"]}
          opacity={0.85}
        />
      ))}
      {(map.chapters ?? []).slice(1).map((c, i) => (
        <rect key={i} x={(c.start / d) * 1000 - 1.5} y={0} width={3} height={24} fill="#141413" />
      ))}
    </svg>
  );
}

export function StoryCard({ ctx, onOpenStory, disabled }: { ctx: StoryContext; onOpenStory: () => void; disabled?: boolean }) {
  const { story, kind } = ctx;
  const map = story?.status === "ready" ? story.map : null;
  const facts = [kind ? KIND_LABEL[kind] : null, ctx.year, map ? clock(map.duration) : null].filter(Boolean).join(" · ");
  const outdated = map && map.version < 4;

  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="space-y-1">
        <h3 className="text-[15px] font-semibold leading-snug">{ctx.title ?? "This title"}</h3>
        {facts && <p className="text-xs text-muted-foreground">{facts}</p>}
      </div>

      {!kind && (
        <div className="space-y-2 rounded-lg bg-muted/60 p-3">
          <p className="text-sm">What is this?</p>
          <div className="flex flex-wrap gap-1.5">
            {ASKABLE.map((k) => (
              <button
                key={k}
                type="button"
                disabled={disabled}
                onClick={() => void ctx.setKind(k)}
                className="rounded-full border border-border px-3 py-1 text-xs hover:border-brand-500 hover:text-foreground"
              >
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>
        </div>
      )}

      {!story || story.status === "building" ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {story?.status === "building" ? "Reading the story. This takes a few minutes." : "Loading the story…"}
        </p>
      ) : !map ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            {story.status === "failed" ? story.error ?? "The story couldn't be read." : "The story hasn't been read yet."}
          </p>
          <Button size="sm" onClick={() => void ctx.rebuild()} disabled={disabled}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            {story.status === "failed" ? "Try again" : "Read the story"}
          </Button>
        </div>
      ) : (
        <>
          {map.logline && <p className="text-sm leading-relaxed">{map.logline}</p>}
          <Strip map={map} />
          <p className="text-xs text-muted-foreground">
            {(map.chapters ?? []).length} chapters · {map.units.length} story beats · {map.characters.length} people
            {map.moments.some((m) => m.storyPoint) && ` · ${map.moments.filter((m) => m.storyPoint).length} story points`}
          </p>
          {outdated && (
            <div className={cn("flex items-center justify-between gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs")}>
              <span>Read before the runbook's cut notes existed.</span>
              <button type="button" className="shrink-0 font-medium text-brand-700 hover:underline dark:text-brand-300" onClick={() => void ctx.rebuild()} disabled={disabled}>
                Read it again
              </button>
            </div>
          )}
          <Button className="w-full" onClick={onOpenStory}>
            <BookOpen className="mr-1.5 h-4 w-4" />
            Open Narrative IQ
          </Button>
        </>
      )}
    </section>
  );
}
