/**
 * The clip a producer can put in front of a cut's parts (an intro, a show
 * open, a sponsor slate). Stored on the project; Remotion renders it ahead
 * of the part, so it's inside every exported file.
 *
 * Mirrored in backend/src/utils/introClip.ts — change both together.
 */
export type IntroPlacement = "first" | "every";

export interface IntroClip {
  /** Media-bucket key, under intro-clips/{projectId}/. */
  key: string;
  name: string;
  durationSec: number;
  placement: IntroPlacement;
  setAt?: string;
}

/** What a part's render depends on: part of its fingerprint. */
export interface IntroForRender {
  key: string;
  durationSec: number;
}

export const INTRO_MAX_SECONDS = 30;

/** The clip this part opens with, if any: every part, or only the first part of the cut. */
export function introForSegment(
  intro: IntroClip | null | undefined,
  segmentId: string,
  firstSegmentId: string | null | undefined,
): IntroForRender | null {
  if (!intro?.key || !(intro.durationSec > 0)) return null;
  if (intro.placement === "first" && segmentId !== firstSegmentId) return null;
  return { key: intro.key, durationSec: Math.round(intro.durationSec * 1000) / 1000 };
}

/** The cut's first part: the earliest segment in story order. */
export function firstSegmentIdOf(segments: Array<{ id: string; startTime: number }> | null | undefined): string | null {
  if (!segments?.length) return null;
  return segments.reduce((a, b) => (b.startTime < a.startTime ? b : a)).id;
}

/** A stored clip, checked: anything malformed means no clip. */
export function parseIntroClip(v: unknown, projectId: string): IntroClip | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const key = typeof o.key === "string" ? o.key : "";
  if (!key.startsWith(`intro-clips/${projectId}/`)) return null;
  const durationSec = Number(o.durationSec);
  if (!(durationSec > 0 && durationSec <= INTRO_MAX_SECONDS + 0.5)) return null;
  return {
    key,
    name: typeof o.name === "string" ? o.name.slice(0, 200) : "Intro clip",
    durationSec,
    placement: o.placement === "first" ? "first" : "every",
    ...(typeof o.setAt === "string" ? { setAt: o.setAt } : {}),
  };
}
