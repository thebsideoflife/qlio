import type {
  CaptionSettings,
  GlobalFramingSettings,
  SegmentFraming,
} from "@/remotion/types";
import { getEffectiveKeyframes } from "@/remotion/types";
import type { WordEdit } from "@/remotion/captionGrouping";
import type { Segment } from "@/store/editorSlice";
import { burnedCaptionSettings } from "@/remotion/captionPlacement";

// Keep in lockstep with backend/src/utils/segmentRenderFingerprint.ts. Bump
// when a Remotion bundle change alters output without changing project inputs.
export const RENDER_PIPELINE_VERSION = 15;

function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, val) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(
          Object.keys(val as Record<string, unknown>)
            .sort()
            .map((k) => [k, (val as Record<string, unknown>)[k]]),
        )
      : val,
  );
}

function sortedWordEdits(
  wordEdits: Record<string, WordEdit> | null | undefined,
): Array<[string, WordEdit]> {
  if (!wordEdits) return [];
  return Object.keys(wordEdits)
    .sort()
    .map((key) => {
      const edit = wordEdits[key];
      // `estimated` is a review flag; it never changes the burn-in.
      return [
        key,
        edit && typeof edit === "object"
          ? { value: edit.value, start: edit.start, end: edit.end }
          : edit,
      ] as [string, WordEdit];
    });
}

function normalizeFraming(framing: SegmentFraming | undefined) {
  if (!framing) return null;
  const keyframes = getEffectiveKeyframes(framing)
    .map((kf) => ({
      time: kf.time,
      focusX: kf.focusX,
      focusY: kf.focusY,
      zoom: kf.zoom,
    }))
    .sort((a, b) => a.time - b.time);
  return { aspectRatio: framing.aspectRatio, keyframes };
}

/** Stable hash of render-relevant segment + project settings. */
export function computeSegmentRenderFingerprint(
  segment: Pick<Segment, "startTime" | "endTime" | "framing">,
  captionSettings: CaptionSettings,
  globalFraming: GlobalFramingSettings,
  transcriptionVersion?: string | null,
  /** The clip this part opens with; only present when there is one, so parts without it hash as before. */
  intro?: { key: string; durationSec: number } | null,
): string {
  const burned = burnedCaptionSettings(captionSettings);
  const payload = {
    renderPipelineVersion: RENDER_PIPELINE_VERSION,
    startTime: segment.startTime,
    endTime: segment.endTime,
    framing: normalizeFraming(segment.framing),
    captions: {
      // As burned in: off when captions go out as files only; Shorts placement moves them
      enabled: burned.enabled,
      style: burned.style,
      activeLanguage: captionSettings.activeLanguage || "original",
      ...(burned.enabled && transcriptionVersion
        ? { transcriptionVersion }
        : {}),
      // Word edits (text, deletions and timing) change the burn-in.
      // Sorted so key order never changes the hash.
      ...(burned.enabled
        ? { wordEdits: sortedWordEdits(captionSettings.wordEdits) }
        : {}),
    },
    aspectRatio: globalFraming.aspectRatio,
    framingEnabled: globalFraming.enabled !== false,
    // Coerce to boolean so old projects (squareTop undefined) hash identically
    // to squareTop=false — keeps the frontend and backend fingerprints in lockstep.
    squareTop: !!globalFraming.squareTop,
    ...(intro ? { intro: { key: intro.key, durationSec: intro.durationSec } } : {}),
  };

  // Sort keys: caption styles come back from DynamoDB (and default merges) in
  // arbitrary key order, and order must not make identical renders look stale.
  const str = stableStringify(payload);
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h) ^ str.charCodeAt(i);
  }
  return (h >>> 0).toString(16);
}

export interface SegmentRenderCache {
  segmentId: string;
  title: string;
  url: string;
  contentHash?: string;
}

export function isSegmentRenderStale(
  cached: SegmentRenderCache | undefined,
  currentHash: string,
): boolean {
  if (!cached?.url) return false;
  if (!cached.contentHash) return true; // Unknown state = treat as stale
  return cached.contentHash !== currentHash;
}
