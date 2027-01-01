/**
 * Our scene metadata → YouTube's video fields, inside YouTube's limits:
 *   title        ≤ 100 characters, no < or >
 *   description  ≤ 5,000 bytes, no < or >
 *   tags         ≤ 500 characters in all (a tag with a space counts its quotes)
 * Plus the publish schedule for a series released one scene at a time.
 */
import type { StoredSegmentMetadata } from "../../types/segment-metadata";
import type { VideoResource } from "./api";

export const SHORTS_MAX_SECONDS = 180;

export type Privacy = VideoResource["status"]["privacyStatus"];

export interface PublishOptions {
  privacy: Privacy;
  /** "now": publish as uploaded. "scheduled": first scene at startAt, then one every intervalHours. */
  schedule: { mode: "now" } | { mode: "scheduled"; startAt: string; intervalHours: number };
  playlist: { mode: "none" } | { mode: "create"; title: string };
  madeForKids: boolean;
  categoryId: string;
  /** "scene": the scene's own title. "series": "Scene title | Series, Part 3". "search": the AEO pass's search title. */
  titleStyle: "scene" | "series" | "search";
}

/** "Just publish": every part goes up private, in series order, titled "Scene | Series, Part N"; the producer changes anything else in YouTube Studio. */
export const DEFAULT_PUBLISH_OPTIONS: PublishOptions = {
  privacy: "private",
  schedule: { mode: "now" },
  playlist: { mode: "none" },
  madeForKids: false,
  categoryId: "24",
  titleStyle: "series",
};

export const YOUTUBE_CATEGORIES: Record<string, string> = {
  "1": "Film & Animation",
  "24": "Entertainment",
  "22": "People & Blogs",
  "27": "Education",
  "17": "Sports",
};

const clean = (s: string) => s.replace(/[<>]/g, "").replace(/\s+/g, " ").trim();

function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  const slice = s.slice(0, max - 1);
  const space = slice.lastIndexOf(" ");
  return `${(space > max * 0.6 ? slice.slice(0, space) : slice).trimEnd()}…`;
}

/** Trim to a byte budget (YouTube counts description length in bytes). */
function cutBytes(s: string, maxBytes: number): string {
  if (Buffer.byteLength(s, "utf8") <= maxBytes) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (Buffer.byteLength(`${s.slice(0, mid)}…`, "utf8") <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return `${s.slice(0, lo).trimEnd()}…`;
}

export function videoTitle(sceneTitle: string, series: string, part: number, style: PublishOptions["titleStyle"], searchTitle?: string | null): string {
  if (style === "search" && searchTitle && clean(searchTitle)) return cut(clean(searchTitle), 100);
  const scene = clean(sceneTitle) || `Part ${part}`;
  if (style === "scene" || !clean(series)) return cut(scene, 100);
  const tail = ` | ${clean(series)}, Part ${part}`;
  if (tail.length >= 60) return cut(scene, 100);
  return `${cut(scene, 100 - tail.length)}${tail}`;
}

/** The AEO pass's ready-made package for this upload: Shorts for a vertical scene of 3 minutes or less. */
export function platformPackage(meta: StoredSegmentMetadata | undefined, isShort: boolean) {
  const p = meta?.aeo?.platforms;
  return (isShort ? p?.youtube_shorts ?? p?.youtube : p?.youtube ?? p?.youtube_shorts) ?? null;
}

export function videoDescription(meta: StoredSegmentMetadata | undefined, series: string, part: number, total: number, isShort = true): string {
  const pkg = platformPackage(meta, isShort);
  const d = meta?.descriptions;
  // Keep paragraph breaks from the AEO package; only strip what YouTube rejects
  const body = (pkg?.description ?? "").replace(/[<>]/g, "").trim() || clean(d?.paragraph || d?.two_sentences || d?.short || "");
  const tags = (pkg?.hashtags ?? [])
    .map((h) => clean(h).replace(/^#?/, "#").replace(/\s+/g, ""))
    .filter((h) => h.length > 1)
    .slice(0, isShort ? 4 : 5);
  // #Shorts helps YouTube place a Short; YouTube shows the first three hashtags above the title
  if (isShort && !tags.some((h) => h.toLowerCase() === "#shorts")) tags.push("#Shorts");
  const hashtags = tags.join(" ");
  const lines = [body, clean(series) ? `${clean(series)}, Part ${part} of ${total}.` : `Part ${part} of ${total}.`, hashtags].filter(Boolean);
  return cutBytes(lines.join("\n\n"), 5000);
}

/** Tags from the scene's characters, cast, places, mood and theme, de-duplicated, within 500 characters. */
export function videoTags(meta: StoredSegmentMetadata | undefined, series: string, isShort = true): string[] {
  const aeo = meta?.aeo;
  const tags = meta?.tags;
  const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []).map((x) => clean(String(x))).filter(Boolean);
  const candidates = [
    clean(series),
    ...list(platformPackage(meta, isShort)?.tags),
    ...list(aeo?.entities?.cast),
    ...list(aeo?.entities?.characters),
    ...list(aeo?.entities?.locations),
    ...list(tags?.theme),
    ...list(tags?.mood),
  ].filter(Boolean);
  const out: string[] = [];
  const seen = new Set<string>();
  let used = 0;
  for (const t of candidates) {
    const tag = t.replace(/[,"]/g, "").slice(0, 30);
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    const cost = tag.length + (tag.includes(" ") ? 2 : 0) + (out.length ? 1 : 0);
    if (used + cost > 500) break;
    out.push(tag);
    seen.add(key);
    used += cost;
  }
  return out;
}

/** When scene `index` (0-based) goes public; null publishes on upload. */
export function publishAtFor(options: PublishOptions, index: number, now = Date.now()): string | null {
  if (options.schedule.mode !== "scheduled") return null;
  const start = Date.parse(options.schedule.startAt);
  const step = Math.max(1, options.schedule.intervalHours) * 3600_000;
  const t = start + index * step;
  // YouTube needs a future time; a scene whose slot has passed goes out on upload
  return t > now + 5 * 60_000 ? new Date(t).toISOString() : null;
}

export function videoResource(opts: {
  sceneTitle: string;
  series: string;
  part: number;
  total: number;
  meta: StoredSegmentMetadata | undefined;
  options: PublishOptions;
  publishAt: string | null;
  /** Vertical and 3 minutes or less: YouTube files it as a Short. */
  isShort: boolean;
  /** BCP-47 language of the title, description and audio. */
  language?: string;
}): VideoResource {
  return {
    snippet: {
      title: videoTitle(opts.sceneTitle, opts.series, opts.part, opts.options.titleStyle, platformPackage(opts.meta, opts.isShort)?.title ?? opts.meta?.aeo?.search?.title),
      description: videoDescription(opts.meta, opts.series, opts.part, opts.total, opts.isShort),
      tags: videoTags(opts.meta, opts.series, opts.isShort),
      categoryId: opts.options.categoryId,
      ...(opts.language ? { defaultLanguage: opts.language, defaultAudioLanguage: opts.language } : {}),
    },
    status: {
      // A scheduled video must be uploaded private; YouTube flips it public at publishAt
      privacyStatus: opts.publishAt ? "private" : opts.options.privacy,
      ...(opts.publishAt ? { publishAt: opts.publishAt } : {}),
      selfDeclaredMadeForKids: opts.options.madeForKids,
      embeddable: true,
      containsSyntheticMedia: false,
    },
  };
}

/** Checks the publish options a producer sent; returns the cleaned options or why they're unusable. */
export function parseOptions(raw: unknown): { ok: true; value: PublishOptions } | { ok: false; error: string } {
  const r = (raw ?? {}) as Record<string, unknown>;
  const privacy = r.privacy;
  if (privacy !== "public" && privacy !== "unlisted" && privacy !== "private") return { ok: false, error: "privacy must be public, unlisted or private" };
  if (typeof r.madeForKids !== "boolean") return { ok: false, error: "Say whether the videos are made for kids (YouTube requires it)" };
  const categoryId = typeof r.categoryId === "string" && YOUTUBE_CATEGORIES[r.categoryId] ? r.categoryId : "1";
  const s = (r.schedule ?? { mode: "now" }) as Record<string, unknown>;
  let schedule: PublishOptions["schedule"] = { mode: "now" };
  if (s.mode === "scheduled") {
    const startAt = typeof s.startAt === "string" ? s.startAt : "";
    if (Number.isNaN(Date.parse(startAt))) return { ok: false, error: "Pick when the first scene goes out" };
    if (privacy !== "public") return { ok: false, error: "Scheduled releases go public on schedule; choose public to schedule" };
    const intervalHours = Number(s.intervalHours);
    if (!(intervalHours >= 1 && intervalHours <= 24 * 30)) return { ok: false, error: "Space releases between 1 hour and 30 days apart" };
    schedule = { mode: "scheduled", startAt: new Date(startAt).toISOString(), intervalHours };
  }
  const p = (r.playlist ?? { mode: "none" }) as Record<string, unknown>;
  const playlist: PublishOptions["playlist"] =
    p.mode === "create" && typeof p.title === "string" && p.title.trim() ? { mode: "create", title: clean(p.title).slice(0, 150) } : { mode: "none" };
  const titleStyle = r.titleStyle === "scene" || r.titleStyle === "search" ? r.titleStyle : "series";
  return { ok: true, value: { privacy, schedule, playlist, madeForKids: r.madeForKids, categoryId, titleStyle } };
}

/** A BCP-47 tag YouTube accepts for the cut's language: the caption language, else the source's, else English. */
export function youtubeLanguage(activeLanguage: unknown, sourceLanguage: unknown): string {
  const pick = (v: unknown) => (typeof v === "string" && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/i.test(v.trim()) ? v.trim() : null);
  const active = typeof activeLanguage === "string" && activeLanguage !== "original" ? pick(activeLanguage) : null;
  return active ?? pick(sourceLanguage) ?? "en";
}

/** Problems YouTube would refuse or quietly change, for the export's YouTube file. */
export function videoChecks(video: VideoResource, durationSec: number, vertical: boolean): string[] {
  const out: string[] = [];
  const t = video.snippet.title;
  if (!t) out.push("Title is empty");
  if (t.length > 100) out.push("Title is over 100 characters");
  if (/[<>]/.test(t + video.snippet.description)) out.push("Title or description has < or >");
  if (Buffer.byteLength(video.snippet.description, "utf8") > 5000) out.push("Description is over 5,000 bytes");
  const tagChars = video.snippet.tags.reduce((n, tag, i) => n + tag.length + (tag.includes(" ") ? 2 : 0) + (i ? 1 : 0), 0);
  if (tagChars > 500) out.push("Tags are over 500 characters");
  const hashtags = (video.snippet.title + " " + video.snippet.description).match(/#[\p{L}\p{N}_]+/gu) ?? [];
  if (hashtags.length > 60) out.push("Over 60 hashtags: YouTube ignores them all");
  if (vertical && durationSec > SHORTS_MAX_SECONDS) out.push(`Runs ${Math.floor(durationSec / 60)}:${String(Math.round(durationSec % 60)).padStart(2, "0")}, past the 3:00 Shorts limit`);
  return out;
}
