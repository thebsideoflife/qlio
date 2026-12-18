/**
 * The Story Map: one read of the whole script, done once per source video and
 * reused by every cut. It answers "what are the segments of this story?"
 * before anyone decides which of them to keep.
 */
import type { EdgeQuality, Sentence } from "./sentences";

/** Bump when the shape or the prompt changes enough to rebuild old maps. */
export const STORY_MAP_VERSION = 4;

export type UnitRole =
  | "cold_open"
  | "setup"
  | "inciting"
  | "rising"
  | "turn"
  | "climax"
  | "resolution"
  | "button"
  | "aside"
  | "recap"
  | "tease"
  | "credits";

export const UNIT_ROLES: UnitRole[] = [
  "cold_open", "setup", "inciting", "rising", "turn", "climax", "resolution", "button", "aside", "recap", "tease", "credits",
];

export const MOMENT_KINDS = ["hook", "quote", "reveal", "laugh", "cliffhanger", "emotional", "death"] as const;
export type MomentKind = (typeof MOMENT_KINDS)[number];

/** What a unit does for the story; decides what goes first at a keep level. */
export const UNIT_CONTRIBUTIONS = ["core", "supporting", "connective", "detour", "plumbing"] as const;
export type UnitContribution = (typeof UNIT_CONTRIBUTIONS)[number];

/** How a unit plays to a viewer: drives its colour in the Story view. */
export const UNIT_FEELS = ["warm", "funny", "tense", "provocative", "dark", "low_key"] as const;
export type UnitFeel = (typeof UNIT_FEELS)[number];

export interface StorySpan {
  title: string;
  summary: string | null;
  firstUnit: string;
  lastUnit: string;
  start: number;
  end: number;
}

/** A story unit: the candidate segment. Code owns every time; the model picks sentence ids. */
export interface StoryUnit {
  id: string;
  /** First and last sentence ids (inclusive). */
  first: string;
  last: string;
  title: string;
  summary: string;
  who: string[];
  where: string | null;
  /** "A", "B", "C"… or null when it belongs to no storyline. */
  storyline: string | null;
  role: UnitRole;
  /** 1–5: how well it plays to someone who has seen nothing else. */
  standalone: number;
  /** 1–5: how compelling it is. */
  strength: number;
  /** Best line to open on, inside the unit (sentence id) or null. */
  hook: string | null;
  /** Where the unit lands (sentence id) or null. */
  payoff: string | null;
  /** Reveals something a promo must not give away. */
  spoiler: boolean;
  /** Its meaning depends on what's on screen (little or no dialogue carries it). */
  needsVisual: boolean;
  feel: UnitFeel;
  notes: string | null;
  /** What it does for the story (null on maps before v4). */
  contribution: UnitContribution | null;
  /** How the unit ends: something left open, or it lands. */
  endsOn: "unresolved" | "resolved" | null;
  /** What is left hanging, or how it lands. */
  endsWith: string | null;
  /** Sentences a scene can end right before: the answer, the reveal, the name about to land. */
  cutBefore: Array<{ sentence: string; why: string }>;
  /** Lines worth a title: verbatim runs of words from one sentence. */
  quotes: Array<{ sentence: string; text: string }>;
  /** Whether its first line is one a scene can open on. */
  opener: "strong" | "weak" | null;
  /** Speech with a little air before and after: where a cut of this unit goes. */
  start: number;
  end: number;
  /** The unit's share of the timeline, including the silence around it (units tile the source). */
  outerStart: number;
  outerEnd: number;
  edgeIn: EdgeQuality;
  edgeOut: EdgeQuality;
  /** Code moved the model's boundaries to make the units cover the script in order. */
  repaired?: boolean;
}

export interface StoryMap {
  version: number;
  assetId: string;
  createdAt: string;
  model: string;
  duration: number;
  logline: string;
  kind: string;
  tone: string;
  characters: Array<{ name: string; description: string; firstSentence: string | null }>;
  storylines: Array<{ id: string; summary: string }>;
  ending: { summary: string; sentence: string | null } | null;
  /** Large movements and named stretches, each starting at a unit (both tile the source). */
  acts: StorySpan[];
  chapters: StorySpan[];
  /** storyPoint: the story can't be followed without it; a cut keeps it or says why not. */
  moments: Array<{ sentence: string; kind: MomentKind; why: string; time: number; storyPoint?: boolean }>;
  /** How much of this title a microseries should keep (1 Everything … 5 Re-author), and why. */
  keepLevel: { level: number; why: string } | null;
  units: StoryUnit[];
  sentences: Sentence[];
  /** Share of the source covered by speech (0–1). Low: the story is mostly visual. */
  dialogueCoverage: number;
  /** Problems code found and fixed in the model's answer, for the record. */
  repairs: string[];
  /** Set when a producer corrected the map by hand. */
  editedAt?: string;
}
