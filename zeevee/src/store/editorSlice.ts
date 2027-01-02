import type { IntroClip } from "@/lib/introClip";
import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type {
  CaptionSettings,
  CaptionWord,
  CaptionStyle,
  CaptionLine,
  SegmentFraming,
  FramingKeyframe,
  AspectRatio,
  GlobalFramingSettings,
} from "@/remotion/types";
import {
  DEFAULT_CAPTION_SETTINGS,
  DEFAULT_SEGMENT_FRAMING,
  DEFAULT_GLOBAL_FRAMING,
  getEffectiveKeyframes,
} from "@/remotion/types";
import {
  addedWords,
  captionGroupingOptions,
  captionWordText,
  editedWord,
  isAddedWordKey,
  isDeletedCaptionWord,
  nextAddedWordKey,
  separateTypedWords,
  groupWordsIntoCaptions,
  holdCaptions,
  splitEditedWord,
  wordEditKey,
  distinctWordTimings,
  naturalCase,
} from "@/remotion/captionGrouping";
import { isOriginalCaptionLanguage } from "@/lib/transcript";
import { reanchorKeyframesToTimeline } from "@/lib/timelineKeyframes";
import {
  frameToTime,
  sameFrame,
} from "@/remotion/framingInterpolation";
import {
  segmentFrameBounds,
  storedTimeToClipFrame,
} from "@/remotion/segmentFrameBounds";

export interface Segment {
  id: string;
  startTime: number; // in seconds
  endTime: number; // in seconds
  title: string;
  description: string;
  characters: string[];
  sceneTags: string[];
  keyDialogue: string;
  confidence: number;
  framing?: SegmentFraming;
}

interface EditorState {
  segments: Segment[];
  selectedSegmentId: string | null;
  selectedKeyframeId: string | null;
  currentTime: number;
  duration: number;
  projectTitle: string;
  assetName: string;
  assetId: string | null;
  // Sync tracking - uses version numbers to avoid race conditions
  projectId: string | null;
  localVersion: number; // Increments on each local edit
  syncedVersion: number; // Tracks last successfully synced version
  isSyncing: boolean;
  /** While the IQ agent is running it owns the cut server-side — autosave stands down. */
  agentRunActive: boolean;
  // Caption state
  /** The transcript as transcribed (deduped), before word edits. */
  sourceWords: CaptionWord[];
  /** sourceWords with edits applied, in time order. `key` is the word-edit key. */
  transcriptWords: TranscriptWord[];
  captions: CaptionLine[];
  captionSettings: CaptionSettings;
  originalLanguage: string | null;
  transcriptionVersion: string | null;
  /** The clip played before the cut's parts; saved straight to the project, not by autosave. */
  introClip: IntroClip | null;
  transcriptionStatus: "pending" | "ready" | "failed" | null;
  translations: Record<string, string>;
  // Framing state
  globalFraming: GlobalFramingSettings;
  /** Probed source fps. Keyframe times snap to this clip-frame grid. */
  sourceFps: number | null;
  // Keyframe toggle — shows keyframe lane + framing controls
  showKeyframes: boolean;
  /** Segment edge open in the trim lens (timeline and script both show it). Not undoable. */
  trimTarget: { segmentId: string; edge: "start" | "end" } | null;
  // Last rendered segments - cached to avoid re-renders
  lastSegmentRenders:
    | {
        segmentId: string;
        title: string;
        url: string;
        contentHash?: string;
      }[]
    | null;
  // Export metadata from Pegasus (cached on project)
  segmentMetadata: import("@/lib/segmentMetadataFingerprint").SegmentMetadataCache[] | null;
  projectThumbnailUrl: string | null;
  /** IQ panel inputs — `project.metadata` generation fields. */
  generationMetadata: GenerationMetadata | null;
  /** Whether Undo / Redo have a step to apply (history lives in historyMiddleware). */
  history: { canUndo: boolean; canRedo: boolean };
}

/** The editable state one undo step restores. */
export interface EditorSnapshot {
  segments: Segment[];
  captionSettings: CaptionSettings;
  globalFraming: GlobalFramingSettings;
  captions: CaptionLine[];
  transcriptWords: TranscriptWord[];
  selectedSegmentId: string | null;
}

/** Panel inputs stored on `project.metadata`. */
export interface GenerationMetadata {
  userPrompt?: string | null;
  purpose?: string | null;
  format?: string | null;
  assetType?: string | null;
  platform?: string | null;
  minSegmentDuration?: number | null;
  maxSegmentDuration?: number | null;
  targetPercent?: number | null;
  keepLevel?: number | null;
  medium?: "phone" | "tv" | null;
}

const GENERATION_META_KEYS: (keyof GenerationMetadata)[] = [
  "userPrompt",
  "purpose",
  "format",
  "assetType",
  "platform",
  "minSegmentDuration",
  "maxSegmentDuration",
  "targetPercent",
  "keepLevel",
  "medium",
];

function generationMetadataEqual(
  a: GenerationMetadata | null | undefined,
  b: GenerationMetadata,
): boolean {
  for (const key of GENERATION_META_KEYS) {
    if ((a?.[key] ?? null) !== (b[key] ?? null)) return false;
  }
  return true;
}

const initialState: EditorState = {
  segments: [],
  selectedSegmentId: null,
  selectedKeyframeId: null,
  currentTime: 0,
  duration: 0,
  projectTitle: "",
  assetName: "",
  assetId: null,
  // Sync tracking - uses version numbers to avoid race conditions
  projectId: null,
  localVersion: 0,
  syncedVersion: 0,
  isSyncing: false,
  agentRunActive: false,
  // Caption state
  sourceWords: [],
  transcriptWords: [],
  captions: [],
  captionSettings: DEFAULT_CAPTION_SETTINGS,
  originalLanguage: null,
  transcriptionVersion: null,
  introClip: null,
  transcriptionStatus: null,
  translations: {},
  // Framing state
  globalFraming: DEFAULT_GLOBAL_FRAMING,
  sourceFps: null,
  showKeyframes: false,
  trimTarget: null,
  // Last rendered segments
  lastSegmentRenders: null,
  segmentMetadata: null,
  projectThumbnailUrl: null,
  generationMetadata: null,
  history: { canUndo: false, canRedo: false },
};

/** A transcript word as the editor shows it; `key` addresses its word edit. */
export type TranscriptWord = CaptionWord & {
  key: string;
  /** Timing was guessed (typed-in words split evenly) and needs checking. */
  estimated?: boolean;
};

// Helper to mark state as edited
// Note: Does NOT clear lastSegmentRenders - user decides when to re-render
/** Original-language captions are grouped from the transcript words; translations are line text. */
const showingOriginalCaptions = (state: EditorState): boolean => {
  const active = state.captionSettings.activeLanguage;
  return (
    isOriginalCaptionLanguage(active, state.originalLanguage) ||
    !active ||
    !state.translations[active]
  );
};

/**
 * Regroup the original-language captions so the words on screen fit the
 * caption box for the current style and output aspect (see captionGrouping).
 */
const regroupOriginalCaptions = (state: EditorState) => {
  const wordEdits = state.captionSettings.wordEdits ?? {};
  state.transcriptWords = [
    ...state.sourceWords.map((word) => {
      const key = wordEditKey(word);
      // An edit saved under the key a run of same-timed words used to share still applies to its first word
      const legacyKey = (word as { legacyKey?: string }).legacyKey;
      const has = (k: string | undefined) => k !== undefined && Object.prototype.hasOwnProperty.call(wordEdits, k);
      const edit = has(key) ? wordEdits[key] : has(legacyKey) ? wordEdits[legacyKey!] : undefined;
      const estimated = !!edit && typeof edit === "object" && !!edit.estimated;
      return { ...editedWord(word, edit), key, ...(estimated ? { estimated } : {}) };
    }),
    ...addedWords(wordEdits),
  ].sort((a, b) => a.start - b.start);
  if (!showingOriginalCaptions(state)) return;
  state.captions = groupWordsIntoCaptions(
    state.transcriptWords.flatMap(splitEditedWord),
    captionGroupingOptions(
      state.captionSettings.style,
      state.globalFraming.aspectRatio,
    ),
  );
};

const markEdited = (state: EditorState) => {
  state.localVersion++;
};

// Minimum segment duration (100ms)
const MIN_SEGMENT_DURATION = 0.1;

// Deterministic ID counter for reducers (no Math.random in reducers)
let reducerIdCounter = 0;
function nextId(prefix: string) {
  return `${prefix}-${++reducerIdCounter}`;
}

/** Placement times live on the clip frame grid. Reanchor does not use this. */
function snapPlacementTime(
  time: number,
  startSec: number,
  fps: number | null,
): number {
  if (time <= 0) return 0;
  if (fps == null || !(fps > 0)) return time;
  return frameToTime(storedTimeToClipFrame(time, startSec, fps), fps);
}

/**
 * Convert a chosen playhead offset into a valid interior cut frame.
 * Frame 0 is reserved for the opening hold; the last frame of the segment
 * is exclusive so every cut has at least one frame of hold after it.
 * Duration comes from segmentFrameBounds so off-grid bounds match Remotion.
 */
function clampInteriorCutFrame(
  timeInSegment: number,
  segmentStart: number,
  segmentEnd: number,
  fps: number | null,
): number | null {
  const segmentDuration = segmentEnd - segmentStart;
  if (!(segmentDuration > 0) || !Number.isFinite(timeInSegment)) return null;
  if (fps == null || !(fps > 0)) {
    if (timeInSegment <= 0 || timeInSegment >= segmentDuration) return null;
    return timeInSegment;
  }
  const { durationInFrames } = segmentFrameBounds(
    segmentStart,
    segmentEnd,
    fps,
  );
  if (durationInFrames < 2) return null;
  const clipFrame = storedTimeToClipFrame(timeInSegment, segmentStart, fps);
  // Frame 0 is the opening hold. Do not promote it to frame 1 — that invents
  // a cut and leaves a default/fit frame in between.
  if (clipFrame < 1) return null;
  const frame = Math.min(durationInFrames - 1, clipFrame);
  return frameToTime(frame, fps);
}

function snapFramingPlacement(
  framing: SegmentFraming,
  startSec: number,
  fps: number | null,
): SegmentFraming {
  if (!framing.keyframes?.length) return framing;
  return {
    ...framing,
    keyframes: framing.keyframes.map((kf) => ({
      ...kf,
      time: snapPlacementTime(kf.time, startSec, fps),
    })),
  };
}

/**
 * Build a valid framing object for a sub-range of a segment.
 * Keyframes are filtered to the range [0, newDuration], times are offset,
 * and a keyframe at time=0 is guaranteed. Returns undefined if source has no framing.
 */
function sliceFraming(
  source: SegmentFraming | undefined,
  rangeStartInSegment: number,
  newDuration: number,
  newStartSec: number,
  fps: number | null,
): SegmentFraming | undefined {
  if (!source) return undefined;
  const kfs = getEffectiveKeyframes(source);
  const rangeEnd = rangeStartInSegment + newDuration;

  // Filter keyframes that fall within the new range, adjust times
  const sliced: FramingKeyframe[] = kfs
    .filter((kf) => kf.time >= rangeStartInSegment && kf.time < rangeEnd)
    .map((kf) => ({
      ...kf,
      id: nextId("kf-sl"),
      time: snapPlacementTime(
        kf.time - rangeStartInSegment,
        newStartSec,
        fps,
      ),
    }));

  // Sort after offset adjustment
  sliced.sort((a, b) => a.time - b.time);

  // Ensure there's always a keyframe at time 0
  if (sliced.length === 0 || sliced[0].time > 0) {
    const before = [...kfs]
      .filter((kf) => kf.time <= rangeStartInSegment)
      .sort((a, b) => b.time - a.time)[0];
    const base = before || kfs[0];
    sliced.unshift({
      ...base,
      id: nextId("kf-sl"),
      time: 0,
    });
  }

  // Clamp any keyframe that ended up past the new duration
  const clamped = sliced.filter((kf) => kf.time >= 0 && kf.time < newDuration);
  if (clamped.length === 0) {
    const fallback = sliced[0] || kfs[0];
    clamped.push({ ...fallback, time: 0, id: nextId("kf-fb") });
  }

  const result: SegmentFraming = {
    ...source,
    keyframes: clamped.sort((a, b) => a.time - b.time),
  };
  syncLegacyFromKeyframes(result);
  return result;
}

/**
 * Pin keyframes to the source timeline after a segment's start/end change.
 * Interior times stay put; the first/last settings stretch to the new bounds.
 */
function reanchorSegmentKeyframes(
  state: EditorState,
  segment: Segment,
  oldStart: number,
) {
  if (!segment.framing?.keyframes?.length) return;
  const before = segment.framing.keyframes.length;
  segment.framing.keyframes = reanchorKeyframesToTimeline(
    segment.framing.keyframes,
    oldStart,
    segment.startTime,
    segment.endTime,
  );
  if (segment.framing.keyframes.length === 0) {
    segment.framing.keyframes = [
      {
        id: nextId("kf-fb"),
        time: 0,
        focusX: segment.framing.focusX,
        focusY: segment.framing.focusY,
        zoom: segment.framing.mode === "crop" ? 1.0 : 0.0,
        isAiGenerated: false,
      },
    ];
  }
  syncLegacyFromKeyframes(segment.framing);
  if (
    before !== segment.framing.keyframes.length &&
    state.selectedKeyframeId &&
    !segment.framing.keyframes.some((kf) => kf.id === state.selectedKeyframeId)
  ) {
    state.selectedKeyframeId = segment.framing.keyframes[0]?.id ?? null;
  }
}

/** Sync legacy SegmentFraming fields from the first keyframe */
function syncLegacyFromKeyframes(framing: SegmentFraming) {
  const kfs = framing.keyframes;
  if (!kfs || kfs.length === 0) return;
  const sorted = [...kfs].sort((a, b) => a.time - b.time);
  const first = sorted[0];
  framing.focusX = first.focusX;
  framing.focusY = first.focusY;
  framing.mode = first.zoom >= 0.5 ? "crop" : "fit";
  framing.isAiGenerated = first.isAiGenerated;
  framing.aiReasoning = first.aiReasoning;
}

/**
 * Ensure framing.keyframes is a real array (not undefined/empty).
 * For legacy segments that only have top-level focusX/mode etc.,
 * this materializes a concrete keyframe from those fields.
 * Returns the materialized keyframes array (same reference as framing.keyframes).
 */
let materializeCounter = 0;
function ensureMaterializedKeyframes(
  framing: SegmentFraming,
): FramingKeyframe[] {
  if (framing.keyframes && framing.keyframes.length > 0) {
    return framing.keyframes;
  }
  framing.keyframes = getEffectiveKeyframes(framing).map((kf) => ({
    ...kf,
    id: `kf-mat-${++materializeCounter}`,
  }));
  return framing.keyframes;
}

// Scenes are always chronological: a scene's number is its 1-based position,
// so inserting or deleting one renumbers the scenes after it.
const byStartTime = (a: Segment, b: Segment) => a.startTime - b.startTime;

export const editorSlice = createSlice({
  name: "editor",
  initialState,
  reducers: {
    // Project management
    setProjectId: (state, action: PayloadAction<string | null>) => {
      state.projectId = action.payload;
      // Reset sync state when loading a new project
      state.localVersion = 0;
      state.syncedVersion = 0;
      state.isSyncing = false;
    },
    setSegments: (state, action: PayloadAction<Segment[]>) => {
      state.segments = [...action.payload].sort(byStartTime);
      // Note: setSegments from API load should NOT set dirty
    },
    setProjectMetadata: (
      state,
      action: PayloadAction<{ title: string; assetName: string; assetId?: string | null }>,
    ) => {
      state.projectTitle = action.payload.title;
      state.assetName = action.payload.assetName;
      if (action.payload.assetId !== undefined) {
        state.assetId = action.payload.assetId;
      }
    },
    // Saved immediately through the intro-clip API, not the autosave, so no markEdited.
    setIntroClip: (state, action: PayloadAction<IntroClip | null>) => {
      state.introClip = action.payload;
    },
    // Saved immediately via saveProjectTitle, not the autosave, so no markEdited.
    updateProjectTitle: (state, action: PayloadAction<string>) => {
      state.projectTitle = action.payload;
    },
    selectSegment: (state, action: PayloadAction<string | null>) => {
      state.selectedSegmentId = action.payload;
      state.selectedKeyframeId = null; // Reset keyframe selection when changing segments
    },
    updateSegmentTitle: (
      state,
      action: PayloadAction<{ id: string; title: string }>,
    ) => {
      const segment = state.segments.find((s) => s.id === action.payload.id);
      if (!segment) return;
      segment.title = action.payload.title;
      markEdited(state);
    },

    // Segment editing with push behavior - adjacent segments contract when one expands
    updateSegmentTime: (
      state,
      action: PayloadAction<{ id: string; start: number; end: number }>,
    ) => {
      const { id, start, end } = action.payload;
      const segmentIndex = state.segments.findIndex((s) => s.id === id);
      if (segmentIndex === -1) return;

      const segment = state.segments[segmentIndex];
      const oldStart = segment.startTime;
      const oldEnd = segment.endTime;

      // Sort segments by start time to find neighbors
      const sorted = [...state.segments].sort(
        (a, b) => a.startTime - b.startTime,
      );
      const sortedIndex = sorted.findIndex((s) => s.id === id);

      let newStart = start;
      let newEnd = end;

      // Handle left edge expansion (start moved earlier)
      if (newStart < oldStart) {
        // Find segments that would overlap with the new start
        for (let i = sortedIndex - 1; i >= 0; i--) {
          const prev = sorted[i];
          if (prev.endTime > newStart) {
            // Push the previous segment's end to match our new start
            const prevSegInState = state.segments.find((s) => s.id === prev.id);
            if (prevSegInState) {
              const newPrevEnd = newStart;
              // Don't let the pushed segment become too small
              if (
                newPrevEnd - prevSegInState.startTime >=
                MIN_SEGMENT_DURATION
              ) {
                const prevOldStart = prevSegInState.startTime;
                prevSegInState.endTime = newPrevEnd;
                reanchorSegmentKeyframes(state, prevSegInState, prevOldStart);
              } else {
                // Limit our expansion to not squeeze the neighbor below min
                newStart = prevSegInState.startTime + MIN_SEGMENT_DURATION;
              }
            }
          }
        }
      }

      // Handle left edge contraction (start moved later) - no push needed

      // Handle right edge expansion (end moved later)
      if (newEnd > oldEnd) {
        // Find segments that would overlap with the new end
        for (let i = sortedIndex + 1; i < sorted.length; i++) {
          const next = sorted[i];
          if (next.startTime < newEnd) {
            // Push the next segment's start to match our new end
            const nextSegInState = state.segments.find((s) => s.id === next.id);
            if (nextSegInState) {
              const newNextStart = newEnd;
              // Don't let the pushed segment become too small
              if (
                nextSegInState.endTime - newNextStart >=
                MIN_SEGMENT_DURATION
              ) {
                const nextOldStart = nextSegInState.startTime;
                nextSegInState.startTime = newNextStart;
                reanchorSegmentKeyframes(state, nextSegInState, nextOldStart);
              } else {
                // Limit our expansion to not squeeze the neighbor below min
                newEnd = nextSegInState.endTime - MIN_SEGMENT_DURATION;
              }
            }
          }
        }
      }

      // Handle right edge contraction (end moved earlier) - no push needed

      // Apply the new times to the segment being edited
      segment.startTime = Math.max(0, newStart);
      segment.endTime = Math.min(state.duration, newEnd);
      reanchorSegmentKeyframes(state, segment, oldStart);

      markEdited(state);
    },

    // Called on mouse release — clean up keyframes after resize
    finalizeSegmentEdit: (state) => {
      state.segments = state.segments.filter(
        (s) => s.endTime - s.startTime >= MIN_SEGMENT_DURATION,
      );
      // Drop keyframes that fell outside during a live drag (idempotent
      // if updateSegmentTime already reanchored).
      for (const seg of state.segments) {
        reanchorSegmentKeyframes(state, seg, seg.startTime);
      }
    },
    splitSegment: (
      state,
      action: PayloadAction<{ id: string; atTime?: number }>,
    ) => {
      const { id, atTime } = action.payload;
      const index = state.segments.findIndex((s) => s.id === id);
      if (index !== -1) {
        const segment = state.segments[index];
        // Use provided time or default to midpoint
        const splitPoint =
          atTime !== undefined
            ? atTime
            : segment.startTime + (segment.endTime - segment.startTime) / 2;

        // Ensure split point is within segment bounds
        if (splitPoint <= segment.startTime || splitPoint >= segment.endTime) {
          return;
        }

        // Split time relative to segment start (for keyframe slicing)
        const splitRel = splitPoint - segment.startTime;
        const dur1 = splitRel;
        const dur2 = segment.endTime - splitPoint;

        const newSegment1: Segment = {
          ...segment,
          endTime: splitPoint,
          id: `${segment.id}-a`,
          title: `${segment.title} (Part 1)`,
          framing: sliceFraming(
            segment.framing,
            0,
            dur1,
            segment.startTime,
            state.sourceFps,
          ),
        };
        const newSegment2: Segment = {
          ...segment,
          startTime: splitPoint,
          id: `${segment.id}-b`,
          title: `${segment.title} (Part 2)`,
          framing: sliceFraming(
            segment.framing,
            splitRel,
            dur2,
            splitPoint,
            state.sourceFps,
          ),
        };

        state.segments.splice(index, 1, newSegment1, newSegment2);
        // Select the first half so the user stays oriented
        state.selectedSegmentId = newSegment1.id;
        state.selectedKeyframeId = null;
        markEdited(state);
      }
    },
    addSegment: (
      state,
      action: PayloadAction<{ atTime: number; endTime?: number }>,
    ) => {
      const { atTime } = action.payload;
      const defaultDuration = 60;
      const startTime = atTime;
      const endTime = Math.min(
        action.payload.endTime ?? atTime + defaultDuration,
        state.duration,
      );

      // Don't add if it would be zero-length
      if (endTime <= startTime) return;

      // Push existing segments out of the way
      const sorted = [...state.segments].sort(
        (a, b) => a.startTime - b.startTime,
      );

      for (const seg of sorted) {
        const segInState = state.segments.find((s) => s.id === seg.id);
        if (!segInState) continue;

        // If new segment overlaps with existing segment
        if (startTime < seg.endTime && endTime > seg.startTime) {
          // Push the existing segment's edge that's closer to the new segment center
          const newCenter = (startTime + endTime) / 2;
          if (newCenter > (seg.startTime + seg.endTime) / 2) {
            // New segment is to the right, push existing segment left
            const newEnd = startTime;
            if (newEnd - segInState.startTime >= MIN_SEGMENT_DURATION) {
              const pushedOldStart = segInState.startTime;
              segInState.endTime = newEnd;
              reanchorSegmentKeyframes(state, segInState, pushedOldStart);
            }
          } else {
            // New segment is to the left, push existing segment right
            const newStart = endTime;
            if (segInState.endTime - newStart >= MIN_SEGMENT_DURATION) {
              const pushedOldStart = segInState.startTime;
              segInState.startTime = newStart;
              reanchorSegmentKeyframes(state, segInState, pushedOldStart);
            }
          }
        }
      }

      const newSegment: Segment = {
        id: `seg-${Date.now()}`,
        startTime,
        endTime,
        title: "New Segment",
        description: "",
        characters: [],
        sceneTags: [],
        keyDialogue: "",
        confidence: 1,
      };

      state.segments.push(newSegment);
      state.segments.sort(byStartTime);
      state.selectedSegmentId = newSegment.id;
      markEdited(state);
    },
    /** Join two back-to-back parts into one: the first runs on to the second's end. */
    joinSegments: (state, action: PayloadAction<{ firstId: string; secondId: string }>) => {
      const first = state.segments.find((s) => s.id === action.payload.firstId);
      const second = state.segments.find((s) => s.id === action.payload.secondId);
      if (!first || !second || first.id === second.id) return;
      const offset = second.startTime - first.startTime;
      first.endTime = Math.max(first.endTime, second.endTime);
      // The second part's framing carries on, re-timed onto the joined part
      const theirs = second.framing?.keyframes ?? [];
      if (theirs.length) {
        if (!first.framing) first.framing = { ...(JSON.parse(JSON.stringify(second.framing)) as SegmentFraming), keyframes: [] };
        const mine = first.framing.keyframes ?? [];
        first.framing.keyframes = [
          ...mine.filter((k) => k.time < offset - 1e-3),
          ...theirs.map((k) => ({ ...k, id: nextId("kf-join"), time: Math.round((k.time + offset) * 1000) / 1000 })),
        ].sort((a, b) => a.time - b.time);
        syncLegacyFromKeyframes(first.framing);
      }
      state.segments = state.segments.filter((s) => s.id !== second.id);
      if (state.selectedSegmentId === second.id) state.selectedSegmentId = first.id;
      markEdited(state);
    },
    deleteSegment: (state, action: PayloadAction<string>) => {
      const id = action.payload;
      state.segments = state.segments.filter((s) => s.id !== id);
      if (state.selectedSegmentId === id) {
        state.selectedSegmentId = null;
      }
      markEdited(state);
    },

    // Sync state management
    setSyncing: (state, action: PayloadAction<boolean>) => {
      state.isSyncing = action.payload;
    },
    setAgentRunActive: (state, action: PayloadAction<boolean>) => {
      state.agentRunActive = action.payload;
      if (action.payload) {
        // The agent's writes are authoritative; anything queued locally would
        // only overwrite them with a staler copy.
        state.syncedVersion = state.localVersion;
      }
    },
    markSynced: (state, action: PayloadAction<number>) => {
      // Only update syncedVersion to the version that was actually synced
      // This prevents race conditions where edits made during sync are lost
      state.syncedVersion = action.payload;
    },

    // Playback state
    setCurrentTime: (state, action: PayloadAction<number>) => {
      state.currentTime = action.payload;
    },
    setDuration: (state, action: PayloadAction<number>) => {
      state.duration = action.payload;
    },

    // Caption actions
    setTranscriptWords: (state, action: PayloadAction<CaptionWord[]>) => {
      // Exact duplicates (chunk overlap) go; words with no duration or a shared
      // timing get their own, so every word can be edited (same as the export)
      // Shouted lines come back in capitals; captions show them in sentence case
      state.sourceWords = naturalCase(distinctWordTimings(action.payload));
      // Applies the word edits too.
      regroupOriginalCaptions(state);
    },
    setCaptionLanguageMeta: (
      state,
      action: PayloadAction<{
        originalLanguage: string | null;
        transcriptionVersion?: string | null;
        transcriptionStatus: "pending" | "ready" | "failed" | null;
        translations: Record<string, string>;
      }>,
    ) => {
      state.originalLanguage = action.payload.originalLanguage;
      if (action.payload.transcriptionVersion !== undefined) {
        state.transcriptionVersion = action.payload.transcriptionVersion;
      }
      state.transcriptionStatus = action.payload.transcriptionStatus;
      state.translations = action.payload.translations;
    },
    setTranslations: (
      state,
      action: PayloadAction<Record<string, string>>,
    ) => {
      state.translations = action.payload;
    },
    setCaptionLines: (state, action: PayloadAction<CaptionLine[]>) => {
      state.captions = holdCaptions(action.payload);
    },
    setActiveCaptionLanguage: (
      state,
      action: PayloadAction<{ language: string; lines?: CaptionLine[] }>,
    ) => {
      state.captionSettings.activeLanguage = action.payload.language;
      if (action.payload.lines) {
        state.captions = holdCaptions(action.payload.lines);
      } else {
        regroupOriginalCaptions(state);
      }
      markEdited(state);
    },
    applyTranslatedCaptionLanguage: (
      state,
      action: PayloadAction<{
        language: string;
        lines: CaptionLine[];
        translationUrl: string;
        transcriptionVersion?: string | null;
      }>,
    ) => {
      if (state.transcriptionStatus !== "ready") return;
      const version = action.payload.transcriptionVersion;
      if (
        version &&
        state.transcriptionVersion &&
        version !== state.transcriptionVersion
      ) {
        return;
      }
      if (version) state.transcriptionVersion = version;
      state.translations[action.payload.language] =
        action.payload.translationUrl;
      state.captionSettings.activeLanguage = action.payload.language;
      state.captions = holdCaptions(action.payload.lines);
      markEdited(state);
    },
    restoreActiveCaptionLanguage: (
      state,
      action: PayloadAction<{ language: string; lines?: CaptionLine[] }>,
    ) => {
      state.captionSettings.activeLanguage = action.payload.language;
      if (action.payload.lines) {
        state.captions = holdCaptions(action.payload.lines);
      } else {
        regroupOriginalCaptions(state);
      }
    },
    setCaptionSettings: (state, action: PayloadAction<CaptionSettings>) => {
      state.captionSettings = action.payload;
      // Older edits held several typed words in one; give each its own entry.
      const edits = action.payload.wordEdits;
      const separated = edits ? separateTypedWords(edits) : edits;
      if (separated !== edits) state.captionSettings.wordEdits = separated;
      regroupOriginalCaptions(state);
      // Note: setCaptionSettings from API load should NOT set dirty — unless
      // words were separated, which must be saved so they stay separate.
      if (separated !== edits) markEdited(state);
    },
    updateCaptionStyle: (
      state,
      action: PayloadAction<Partial<CaptionStyle>>,
    ) => {
      state.captionSettings.style = {
        ...state.captionSettings.style,
        ...action.payload,
      };
      // Font size and width change how many words fit a caption.
      regroupOriginalCaptions(state);
      markEdited(state);
    },
    /** Export choices saved with the cut: how captions go out, and where they sit for Shorts. */
    setCaptionExportChoice: (
      state,
      action: PayloadAction<{ delivery?: CaptionSettings["delivery"]; placement?: CaptionSettings["placement"] }>,
    ) => {
      if (action.payload.delivery !== undefined) state.captionSettings.delivery = action.payload.delivery;
      if (action.payload.placement !== undefined) state.captionSettings.placement = action.payload.placement;
      markEdited(state);
    },
    setCaptionsEnabled: (state, action: PayloadAction<boolean>) => {
      state.captionSettings.enabled = action.payload;
      markEdited(state);
    },
    updateCaptionPosition: (
      state,
      action: PayloadAction<{ x: number; y: number }>,
    ) => {
      state.captionSettings.style.position = action.payload;
      markEdited(state);
    },
    /**
     * Edit one transcript word's text and/or timing. Saved in
     * captionSettings.wordEdits (transcript words under their original
     * timing, added words under a "+" key), so it syncs, fingerprints and
     * migrates like any other word edit. Several words typed into one become
     * separate words; clearing an added word removes it.
     */
    updateCaptionWord: (
      state,
      action: PayloadAction<{
        key: string;
        value?: string;
        start?: number;
        end?: number;
        /** Put the word back on its transcribed timing. */
        resetTiming?: boolean;
        /** A person checked the (estimated) timing and it is right. */
        confirmTiming?: boolean;
      }>,
    ) => {
      const { key, resetTiming, confirmTiming } = action.payload;
      const added = isAddedWordKey(key);
      const source = added
        ? undefined
        : state.sourceWords.find((word) => wordEditKey(word) === key);
      const current = state.transcriptWords.find((word) => word.key === key);
      if (!current || (!added && !source)) return;

      const value = action.payload.value ?? current.value;
      const start = resetTiming && source ? source.start : action.payload.start ?? current.start;
      const end = resetTiming && source ? source.end : action.payload.end ?? current.end;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return;

      // Estimated timing stays flagged until the timing is set or confirmed.
      const timingTouched =
        resetTiming || confirmTiming ||
        action.payload.start !== undefined || action.payload.end !== undefined;
      const estimated = !!current.estimated && !timingTouched;
      const timed = { value, start, end, ...(estimated ? { estimated: true } : {}) };

      const edits = { ...(state.captionSettings.wordEdits ?? {}) };
      if (added) {
        if (captionWordText(value) === "") delete edits[key];
        else edits[key] = timed;
      } else {
        edits[key] =
          start === source!.start && end === source!.end && !estimated ? value : timed;
      }
      state.captionSettings.wordEdits = separateTypedWords(edits);
      regroupOriginalCaptions(state);
      markEdited(state);
    },

    /**
     * Insert word(s) right after the word saved under `afterKey`, each as its
     * own added word. They fill the gap before the next word (or a short
     * stretch after the word when there is none) and are flagged estimated
     * so the timing gets checked.
     */
    addCaptionWord: (
      state,
      action: PayloadAction<{ afterKey: string; value: string }>,
    ) => {
      const { afterKey } = action.payload;
      const parts = captionWordText(action.payload.value).split(/\s+/).filter(Boolean);
      const index = state.transcriptWords.findIndex((word) => word.key === afterKey);
      if (parts.length === 0 || index < 0) return;
      const after = state.transcriptWords[index];
      const next = state.transcriptWords
        .slice(index + 1)
        .find((word) => word.start >= after.end && !isDeletedCaptionWord(word.value));

      // New words must land between this word and the next one, so they stay
      // in order. Use the gap before the next word (at most 0.6s a word); with
      // no usable gap, share the second half of this word's time. Either way
      // they are flagged for checking.
      const PER_WORD = 0.3;
      let start = after.end;
      let end = next
        ? Math.min(next.start, start + PER_WORD * 2 * parts.length)
        : start + PER_WORD * parts.length;
      if (end - start < 0.05 * parts.length) {
        start = (after.start + after.end) / 2;
        end = after.end;
      }
      const step = (end - start) / parts.length;
      const round = (t: number) => Math.round(t * 1000) / 1000;

      const edits = { ...(state.captionSettings.wordEdits ?? {}) };
      parts.forEach((value, i) => {
        edits[nextAddedWordKey(edits, afterKey)] = {
          value,
          start: round(start + step * i),
          end: i === parts.length - 1 ? round(end) : round(start + step * (i + 1)),
          estimated: true,
        };
      });
      state.captionSettings.wordEdits = edits;
      regroupOriginalCaptions(state);
      markEdited(state);
    },

    // Framing actions
    setGlobalFraming: (state, action: PayloadAction<GlobalFramingSettings>) => {
      state.globalFraming = action.payload;
      regroupOriginalCaptions(state);
      // Note: setGlobalFraming from API load should NOT set dirty
    },
    setGlobalAspectRatio: (state, action: PayloadAction<AspectRatio>) => {
      state.globalFraming.aspectRatio = action.payload;
      // The output frame changes how many words fit a caption.
      regroupOriginalCaptions(state);
      // Default to crop mode for mobile aspect ratios (9:16)
      const isMobile = action.payload === "9:16";
      // Apply to all segments
      state.segments.forEach((segment) => {
        if (segment.framing) {
          segment.framing.aspectRatio = action.payload;
          // Also set mode to crop for mobile
          if (isMobile) {
            segment.framing.mode = "crop";
          }
        } else {
          segment.framing = {
            ...DEFAULT_SEGMENT_FRAMING,
            aspectRatio: action.payload,
            ...(isMobile && { mode: "crop" }),
          };
        }
      });
      markEdited(state);
    },
    setFramingEnabled: (state, action: PayloadAction<boolean>) => {
      state.globalFraming.enabled = action.payload;
      markEdited(state);
    },
    setSquareTopEnabled: (state, action: PayloadAction<boolean>) => {
      state.globalFraming.squareTop = action.payload;
      markEdited(state);
    },
    setSourceFps: (state, action: PayloadAction<number | null>) => {
      state.sourceFps = action.payload;
    },
    setSegmentFraming: (
      state,
      action: PayloadAction<{ segmentId: string; framing: SegmentFraming }>,
    ) => {
      const segment = state.segments.find(
        (s) => s.id === action.payload.segmentId,
      );
      if (segment) {
        segment.framing = snapFramingPlacement(
          action.payload.framing,
          segment.startTime,
          state.sourceFps,
        );
        markEdited(state);
      }
    },
    applyFramingUpdates: (
      state,
      action: PayloadAction<{
        updates: {
          segmentId: string;
          framing: SegmentFraming;
          atStartTime: number;
          atEndTime: number;
        }[];
      }>,
    ) => {
      let applied = false;
      for (const {
        segmentId,
        framing,
        atStartTime,
        atEndTime,
      } of action.payload.updates) {
        const segment = state.segments.find((s) => s.id === segmentId);
        if (!segment) continue;
        if (
          segment.startTime !== atStartTime ||
          segment.endTime !== atEndTime
        ) {
          continue;
        }
        segment.framing = snapFramingPlacement(
          framing,
          segment.startTime,
          state.sourceFps,
        );
        applied = true;
      }
      if (applied) markEdited(state);
    },
    updateSegmentFraming: (
      state,
      action: PayloadAction<{
        segmentId: string;
        framing: Partial<SegmentFraming>;
      }>,
    ) => {
      const segment = state.segments.find(
        (s) => s.id === action.payload.segmentId,
      );
      if (segment) {
        segment.framing = {
          ...(segment.framing || DEFAULT_SEGMENT_FRAMING),
          ...action.payload.framing,
          isAiGenerated: false, // User is overriding
        };
        markEdited(state);
      }
    },
    updateSegmentFocusX: (
      state,
      action: PayloadAction<{ segmentId: string; focusX: number }>,
    ) => {
      const segment = state.segments.find(
        (s) => s.id === action.payload.segmentId,
      );
      if (segment) {
        segment.framing = {
          ...(segment.framing || DEFAULT_SEGMENT_FRAMING),
          focusX: action.payload.focusX,
          isAiGenerated: false,
        };
        markEdited(state);
      }
    },
    applyFramingToAllSegments: (
      state,
      action: PayloadAction<Partial<SegmentFraming>>,
    ) => {
      state.segments.forEach((segment) => {
        segment.framing = {
          ...(segment.framing || DEFAULT_SEGMENT_FRAMING),
          ...action.payload,
          isAiGenerated: false,
        };
      });
      markEdited(state);
    },

    toggleShowKeyframes: (state) => {
      state.showKeyframes = !state.showKeyframes;
    },

    // Keyframe CRUD actions
    selectKeyframe: (state, action: PayloadAction<string | null>) => {
      state.selectedKeyframeId = action.payload;
    },
    setTrimTarget: (
      state,
      action: PayloadAction<{ segmentId: string; edge: "start" | "end" } | null>,
    ) => {
      state.trimTarget = action.payload;
    },
    setSegmentKeyframes: (
      state,
      action: PayloadAction<{
        segmentId: string;
        keyframes: FramingKeyframe[];
      }>,
    ) => {
      const segment = state.segments.find(
        (s) => s.id === action.payload.segmentId,
      );
      if (!segment) return;
      if (!segment.framing) {
        segment.framing = { ...DEFAULT_SEGMENT_FRAMING };
      }
      segment.framing.keyframes = action.payload.keyframes
        .map((kf) => ({
          ...kf,
          time: snapPlacementTime(
            kf.time,
            segment.startTime,
            state.sourceFps,
          ),
        }))
        .sort((a, b) => a.time - b.time);
      syncLegacyFromKeyframes(segment.framing);
      // Select first keyframe
      if (segment.framing.keyframes.length > 0) {
        state.selectedKeyframeId = segment.framing.keyframes[0].id;
      }
      markEdited(state);
    },
    addFramingKeyframe: (
      state,
      action: PayloadAction<{ segmentId: string; keyframe: FramingKeyframe }>,
    ) => {
      const segment = state.segments.find(
        (s) => s.id === action.payload.segmentId,
      );
      if (!segment || !segment.framing) return;
      const kfs = ensureMaterializedKeyframes(segment.framing);
      const time = clampInteriorCutFrame(
        action.payload.keyframe.time,
        segment.startTime,
        segment.endTime,
        state.sourceFps,
      );
      if (time == null) return;
      const fps = state.sourceFps;
      if (
        fps != null &&
        fps > 0 &&
        kfs.some(
          (k) =>
            storedTimeToClipFrame(k.time, segment.startTime, fps) ===
            storedTimeToClipFrame(time, segment.startTime, fps),
        )
      ) {
        return;
      }
      if (
        !(fps != null && fps > 0) &&
        kfs.some((k) => sameFrame(k.time, time, fps))
      ) {
        return;
      }
      kfs.push({
        ...action.payload.keyframe,
        time,
      });
      kfs.sort((a, b) => a.time - b.time);
      syncLegacyFromKeyframes(segment.framing);
      state.selectedKeyframeId = action.payload.keyframe.id;
      markEdited(state);
    },
    updateFramingKeyframe: (
      state,
      action: PayloadAction<{
        segmentId: string;
        keyframeId: string;
        changes: Partial<FramingKeyframe>;
      }>,
    ) => {
      const segment = state.segments.find(
        (s) => s.id === action.payload.segmentId,
      );
      if (!segment?.framing) return;
      const materialized = ensureMaterializedKeyframes(segment.framing);
      // Resolve the target keyframe — if caller used "legacy-0", find the first materialized one
      let targetId = action.payload.keyframeId;
      if (targetId === "legacy-0" && materialized.length > 0) {
        targetId = materialized[0].id;
        state.selectedKeyframeId = targetId;
      }
      const kf = materialized.find((k) => k.id === targetId);
      if (!kf) return;
      const changes = { ...action.payload.changes };
      if (changes.time != null) {
        const sorted = [...materialized].sort((a, b) => a.time - b.time);
        const isFirst = sorted[0]?.id === kf.id;
        if (isFirst) {
          // Opening hold is pinned to frame 0.
          changes.time = 0;
        } else {
          const snapped = clampInteriorCutFrame(
            changes.time,
            segment.startTime,
            segment.endTime,
            state.sourceFps,
          );
          if (snapped == null) return;
          const fps = state.sourceFps;
          const dup =
            fps != null && fps > 0
              ? materialized.some(
                  (k) =>
                    k.id !== kf.id &&
                    storedTimeToClipFrame(
                      k.time,
                      segment.startTime,
                      fps,
                    ) ===
                      storedTimeToClipFrame(
                        snapped,
                        segment.startTime,
                        fps,
                      ),
                )
              : materialized.some(
                  (k) =>
                    k.id !== kf.id &&
                    sameFrame(k.time, snapped, fps),
                );
          if (dup) return;
          changes.time = snapped;
        }
      }
      Object.assign(kf, changes);
      kf.isAiGenerated = false; // User is overriding
      materialized.sort((a, b) => a.time - b.time);
      syncLegacyFromKeyframes(segment.framing);
      markEdited(state);
    },
    removeFramingKeyframe: (
      state,
      action: PayloadAction<{ segmentId: string; keyframeId: string }>,
    ) => {
      const segment = state.segments.find(
        (s) => s.id === action.payload.segmentId,
      );
      if (!segment?.framing) return;
      const kfs = ensureMaterializedKeyframes(segment.framing);
      // Enforce min 1 keyframe
      if (kfs.length <= 1) return;
      const kf = kfs.find((k) => k.id === action.payload.keyframeId);
      if (!kf) return;
      const sorted = [...kfs].sort((a, b) => a.time - b.time);
      const isFirst = sorted[0].id === kf.id;
      if (isFirst) {
        // Second keyframe absorbs the space — move it to time 0
        sorted[1].time = 0;
      }
      segment.framing.keyframes = kfs.filter(
        (k) => k.id !== action.payload.keyframeId,
      );
      syncLegacyFromKeyframes(segment.framing);
      // If we deleted the selected keyframe, select the new first one
      if (state.selectedKeyframeId === action.payload.keyframeId) {
        state.selectedKeyframeId = segment.framing.keyframes[0]?.id ?? null;
      }
      markEdited(state);
    },

    // Reset state when leaving editor
    resetEditor: () => initialState,

    /**
     * Put back an earlier editable state (undo / redo). Counts as an edit so
     * autosave sends the restored cut to the server.
     */
    restoreEditorSnapshot: (state, action: PayloadAction<EditorSnapshot>) => {
      const snap = action.payload;
      state.segments = [...snap.segments].sort(byStartTime);
      state.captionSettings = snap.captionSettings;
      state.globalFraming = snap.globalFraming;
      state.captions = snap.captions;
      state.transcriptWords = snap.transcriptWords;
      // Rebuild from the current transcript in case it reloaded since.
      if (showingOriginalCaptions(state)) regroupOriginalCaptions(state);
      state.selectedSegmentId =
        snap.selectedSegmentId &&
        state.segments.some((seg) => seg.id === snap.selectedSegmentId)
          ? snap.selectedSegmentId
          : null;
      state.selectedKeyframeId = null;
      markEdited(state);
    },
    setHistoryAvailability: (
      state,
      action: PayloadAction<{ canUndo: boolean; canRedo: boolean }>,
    ) => {
      state.history = action.payload;
    },

    // Render tracking - per-segment renders
    setLastSegmentRenders: (
      state,
      action: PayloadAction<
        {
          segmentId: string;
          title: string;
          url: string;
          contentHash?: string;
        }[]
      >,
    ) => {
      state.lastSegmentRenders = action.payload;
    },
    // Clear cache when user clicks re-render
    clearLastSegmentRenders: (state) => {
      state.lastSegmentRenders = null;
    },
    setSegmentMetadata: (
      state,
      action: PayloadAction<
        import("@/lib/segmentMetadataFingerprint").SegmentMetadataCache[]
      >,
    ) => {
      state.segmentMetadata = action.payload;
    },
    setProjectThumbnailUrl: (
      state,
      action: PayloadAction<string | null>,
    ) => {
      state.projectThumbnailUrl = action.payload;
    },
    /** Load from API — does not mark dirty. */
    setGenerationMetadata: (
      state,
      action: PayloadAction<GenerationMetadata | null>,
    ) => {
      state.generationMetadata = action.payload;
    },
    /** Producer edited panel inputs — picked up by the 10s project sync. */
    updateGenerationMetadata: (
      state,
      action: PayloadAction<GenerationMetadata>,
    ) => {
      const next: GenerationMetadata = {
        ...(state.generationMetadata ?? {}),
        ...action.payload,
      };
      if (generationMetadataEqual(state.generationMetadata, next)) return;
      state.generationMetadata = next;
      markEdited(state);
    },
  },
});

export const {
  setProjectId,
  setSegments,
  setProjectMetadata,
  updateProjectTitle,
  setIntroClip,
  selectSegment,
  updateSegmentTitle,
  updateSegmentTime,
  finalizeSegmentEdit,
  splitSegment,
  addSegment,
  deleteSegment,
  joinSegments,
  setSyncing,
  markSynced,
  setAgentRunActive,
  setCurrentTime,
  setDuration,
  // Caption actions
  setTranscriptWords,
  setCaptionLanguageMeta,
  setTranslations,
  setCaptionLines,
  setActiveCaptionLanguage,
  applyTranslatedCaptionLanguage,
  restoreActiveCaptionLanguage,
  setCaptionSettings,
  updateCaptionStyle,
  setCaptionExportChoice,
  setCaptionsEnabled,
  updateCaptionPosition,
  updateCaptionWord,
  addCaptionWord,
  // Framing actions
  setGlobalFraming,
  setGlobalAspectRatio,
  setFramingEnabled,
  setSquareTopEnabled,
  setSourceFps,
  setSegmentFraming,
  applyFramingUpdates,
  updateSegmentFraming,
  updateSegmentFocusX,
  applyFramingToAllSegments,
  // Keyframe actions
  toggleShowKeyframes,
  selectKeyframe,
  setTrimTarget,
  setSegmentKeyframes,
  addFramingKeyframe,
  updateFramingKeyframe,
  removeFramingKeyframe,
  resetEditor,
  restoreEditorSnapshot,
  setHistoryAvailability,
  // Render tracking
  setLastSegmentRenders,
  clearLastSegmentRenders,
  setSegmentMetadata,
  setProjectThumbnailUrl,
  setGenerationMetadata,
  updateGenerationMetadata,
} = editorSlice.actions;
export default editorSlice.reducer;
