/**
 * Where burned-in captions go, and whether they are burned in at all.
 * MUST stay identical to zeevee/src/remotion/captionPlacement.ts: the render
 * fingerprint, Studio's preview and the renderer all read these.
 *
 * YouTube Shorts covers parts of a 9:16 picture with its own player: the
 * like/comment/share rail down the right (192 of 1080 px), the channel,
 * Subscribe button and title across the bottom (672 of 1920 px), and search
 * at the top (288 px). "shorts" placement keeps captions inside what is left:
 * centred in the clear width (48–888 px, so centre 468 px), in the band just
 * above the title (900–1248 px from the top, centre 1074 px), no wider than
 * 840 px.
 */
export type CaptionDelivery = "burned" | "files" | "both";
export type CaptionPlacement = "studio" | "shorts";

export const SHORTS_CAPTION_SAFE = {
  /** Centre, % of width: 468 / 1080. */
  x: 43.3,
  /** Centre, % of height: 1074 / 1920. */
  y: 56,
  /** % of width: 840 / 1080, rounded down. */
  maxWidth: 77,
} as const;

interface Placed {
  position: { x: number; y: number };
  maxWidth: number;
}

/** The style as it will be drawn: Studio's own position, or the Shorts-safe one. */
export function effectiveCaptionStyle<S extends Placed>(style: S, placement: unknown): S {
  if (placement !== "shorts") return style;
  return {
    ...style,
    position: { x: SHORTS_CAPTION_SAFE.x, y: SHORTS_CAPTION_SAFE.y },
    maxWidth: Math.min(style.maxWidth, SHORTS_CAPTION_SAFE.maxWidth),
  };
}

/** Caption settings as the render sees them: off when they go out as files only, and placed. */
export function burnedCaptionSettings<T extends { enabled: boolean; style: unknown; delivery?: unknown; placement?: unknown }>(settings: T): T {
  const enabled = settings.enabled && settings.delivery !== "files";
  const style = settings.style && typeof settings.style === "object" && "position" in (settings.style as object)
    ? effectiveCaptionStyle(settings.style as Placed, settings.placement)
    : settings.style;
  return { ...settings, enabled, style };
}

/** Caption files (.srt and .vtt) go beside each video. */
export function captionFilesWanted(settings: { delivery?: unknown }): boolean {
  return settings.delivery === "files" || settings.delivery === "both";
}

/**
 * Two separate exports of the same cut, each with its own files:
 *   "standard"        the Export page: captions where Studio puts them, burned in
 *                     or as files as chosen there
 *   "youtube_shorts"  Publish to YouTube: YouTube's Shorts rules, whatever the
 *                     Export page says: captions burned in (YouTube gets no caption
 *                     tracks) and placed clear of the Shorts player
 */
export type RenderTarget = "standard" | "youtube_shorts";

export function captionSettingsForTarget<T extends { enabled: boolean; delivery?: unknown; placement?: unknown }>(settings: T, target: RenderTarget): T {
  if (target === "youtube_shorts") return { ...settings, delivery: "burned", placement: "shorts" };
  return { ...settings, placement: "studio" };
}
