/**
 * Runbooks as data. A runbook is the method for one job (today: "cut"),
 * written as text the editor agent reads plus settings the code reads. They
 * change over time (every edit is a new version) and can be scoped: the
 * global one, one per kind of title, one per asset. A more specific runbook
 * overrides only the settings it names.
 */

export const RUNBOOK_JOBS = ["cut"] as const;
export type RunbookJob = (typeof RUNBOOK_JOBS)[number];

export type RunbookScope =
  | { kind: "global" }
  | { kind: "category"; value: string }
  /** Every episode of one show: value is the series' first title (episodes point at it with parentTitleId). */
  | { kind: "series"; value: string }
  | { kind: "asset"; value: string };

export interface RunbookVersionMeta {
  version: number;
  createdAt: string;
  note: string;
}

export interface RunbookEntry {
  id: string;
  name: string;
  job: RunbookJob;
  scope: RunbookScope;
  /** The version runs use; null while only drafts exist. */
  liveVersion: number | null;
  versions: RunbookVersionMeta[];
  updatedAt: string;
}

export interface RunbookIndex {
  runbooks: RunbookEntry[];
}

export interface RunbookVersion {
  id: string;
  version: number;
  createdAt: string;
  note: string;
  /** Markdown the agent reads. */
  body: string;
  /** Values the code reads; partial for scoped runbooks (they override). */
  settings: Partial<CutSettings>;
  /** A title runbook's read of this one title, which the planner follows. */
  guide?: TitleGuide | null;
  /** Written by the title-runbook read rather than a person. */
  generated?: { model: string; promptVersion: string; storyMapCreatedAt: string } | null;
}

/* ---- Title guide: one title's read, in a form the planner follows ---------- */

export interface TitleGuide {
  /** Who the story is about, most important first. */
  focus: Array<{ name: string; why: string }>;
  /** The self-contained stretches (repo jobs, cases) or storylines, with the call on each. */
  parts: Array<{
    label: string;
    /** First and last story unit (U ids). */
    firstUnit: string;
    lastUnit: string;
    keep: boolean;
    /** 1–5: how strongly it pulls a viewer on to the next part. */
    pull: number;
    why: string;
  }>;
  /** Lines a part should end right before: the next part opens on the answer. */
  cliffhangers: Array<{ sentence: string; why: string; strength: number; text?: string; time?: number }>;
  /** Units the cut must keep, with the reason. */
  mustKeep: Array<{ unit: string; why: string }>;
}

/* ---- Cut settings: every number in the cut that a runbook can change ---- */

export interface KeepLevel {
  level: number;
  name: string;
  /** Plain-words description for the panel. */
  blurb: string;
  /** Share of the source runtime kept, 0–1. */
  min: number;
  max: number;
}

export interface OpeningWindow {
  min: number;
  max: number;
  aim: number;
  /** How much more the break that closes this scene counts. */
  hookWeight: number;
}

export interface CutSettings {
  /** Standard scene window (seconds), used from the scene after the openings. */
  scene: { min: number; max: number; aim: number };
  /** Scenes 1, 2, 3 … of the series. */
  openingScenes: OpeningWindow[];
  /** Scene 1's first hook must land within this many seconds of its start. */
  firstHookWithinSec: number;
  /** A scene's first line begins within this of its start, unless there's a reason. */
  leadInMaxSec: number;
  /** A gap must be at least this long to break in. */
  minBreakGapSec: number;
  /** Silence up to this long between scenes is dropped; longer stays as a lead-in. */
  dropDeadAirUpToSec: number;
  /** Lead-in handle before the first word when there is no camera cut. */
  handleBeforeLineSec: number;
  /** Tail after the last word when there is no camera cut. */
  handleAfterLineSec: number;
  keepLevels: KeepLevel[];
  /** Suggested keep level by kind of title. */
  suggestedLevel: Record<string, number>;
  breakScores: {
    /** Break right before an answer: the cliffhanger. */
    hook: number;
    /** Break at a story-unit end that leaves something unresolved. */
    unitUnresolved: number;
    /** Break at a story-unit end that resolves. */
    unitResolved: number;
    /** Any other sentence break. */
    plain: number;
    onCameraCut: number;
    offCameraCutPenalty: number;
    /** The scene's last 30 s holds a top-quartile loudness window. */
    loudEnding: number;
    /** The next scene opens on a story point. */
    nextOpensOnStoryPoint: number;
    /** The next scene opens on a weak line. */
    weakOpenerPenalty: number;
    /** Cost per second away from the scene's aim. */
    lengthCostPerSec: number;
    /** Per-scene costs to try; a higher cost gives fewer, longer scenes. */
    perSceneCostSweep: number[];
  };
  /** Over-the-window allowance for a hook in Scenes 1–3. */
  openingHookOverrunSec: number;
  /** Keep level this runbook uses when the producer hasn't picked one (overrides the Story Map's suggestion). */
  defaultLevel?: number;
  /** Extra score per strength point (1–5) of a title guide's cliffhanger line. */
  guideCliffhangerBonus?: number;
}

export interface ResolvedRunbook {
  job: RunbookJob;
  settings: CutSettings;
  /** Text for the agent, most general first. */
  body: string;
  /** The most specific runbook's title guide, if one applies. */
  guide: TitleGuide | null;
  /** Which runbooks and versions made this, for stamping runs. */
  stamp: Array<{ id: string; name: string; version: number; scope: RunbookScope }>;
}

export function scopeLabel(scope: RunbookScope): string {
  return scope.kind === "global" ? "Everything" : scope.kind === "category" ? `Kind: ${scope.value}` : scope.kind === "series" ? `Series ${scope.value}` : `Asset ${scope.value}`;
}

export function stampLabel(stamp: ResolvedRunbook["stamp"]): string {
  return stamp.map((s) => `${s.name} v${s.version}`).join(" + ") || "built-in defaults";
}
