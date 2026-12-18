/**
 * Official poster art for titles, from TMDB (The Movie Database).
 * The API key lives in Secrets Manager (`<project>/tmdb-api-key`): either a
 * v3 API key or a v4 read-access token. Images are hot-linked from TMDB's
 * image CDN, as TMDB's terms allow.
 */
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

const secrets = new SecretsManagerClient({});
const TMDB_API = "https://api.themoviedb.org/3";
export const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/w500";

export class PosterArtNotConfigured extends Error {
  constructor() {
    super("Poster search isn't set up: add a TMDB API key in Secrets Manager");
  }
}

let cachedKey: string | null = null;

async function tmdbKey(): Promise<string> {
  if (cachedKey) return cachedKey;
  const arn = process.env.TMDB_SECRET_ARN;
  if (!arn) throw new PosterArtNotConfigured();
  const res = await secrets.send(new GetSecretValueCommand({ SecretId: arn }));
  const key = res.SecretString?.trim();
  if (!key || key.startsWith("REPLACE_ME")) throw new PosterArtNotConfigured();
  cachedKey = key;
  return key;
}

export interface PosterResult {
  tmdbId: number;
  mediaType: "movie" | "tv";
  title: string;
  year: string | null;
  posterUrl: string;
}

/**
 * A search query from a title or file name: drops the extension, episode
 * codes (S01E02, 1x02), quality and edit tags, brackets, separators and a
 * trailing year (returned separately).
 */
export function posterSearchQuery(raw: string): { query: string; year: string | null } {
  let s = String(raw ?? "");
  s = s.replace(/\.(mp4|mov|mkv|m4v|avi|mxf|webm|wmv|mpg|mpeg|ts)$/i, "");
  s = s.replace(/[._]+/g, " ");
  let year: string | null = null;
  const y = /(?:^|[\s([])((?:19|20)\d{2})(?:[\s)\]]|$)/.exec(s);
  if (y) {
    year = y[1];
    s = s.slice(0, y.index) + " " + s.slice(y.index + y[0].length);
  }
  s = s
    .replace(/\b[sS]\d{1,2}\s*[eE]\d{1,3}\b.*$/, " ")
    .replace(/\b\d{1,2}x\d{2}\b.*$/, " ")
    .replace(/\b(season|episode|ep)\s*\d+\b.*$/i, " ")
    .replace(/[([][^)\]]*[)\]]/g, " ")
    .replace(/\b(2160p|1080p|720p|480p|4k|uhd|hdr|web[- ]?dl|webrip|bluray|x264|x265|h264|hevc|proxy|final|v\d+|master|full match|full game|highlights)\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–—:|]+|[\s\-–—:|]+$/g, "")
    .trim();
  return { query: s, year };
}

/** Comparable form of a name: lower case, no punctuation or leading article. */
export function normalizeName(name: string): string {
  return String(name ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/^(the|a|an) /, "")
    .trim();
}

/** Auto-pick only an exact name match (with the year, when the title has one). */
export function confidentMatch(
  query: string,
  year: string | null,
  results: PosterResult[],
): PosterResult | null {
  const want = normalizeName(query);
  if (want.length < 2) return null;
  const exact = results.filter((r) => normalizeName(r.title) === want);
  if (exact.length === 0) return null;
  if (year) return exact.find((r) => r.year === year) ?? null;
  // Several exact matches with no year to tell them apart: too risky
  return exact.length === 1 ? exact[0] : null;
}

interface TmdbItem {
  id: number;
  media_type?: string;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  popularity?: number;
}

export async function searchPosters(
  query: string,
  options: { year?: string | null; kind?: "movie" | "tv" | "any" } = {},
): Promise<PosterResult[]> {
  const q = query.trim();
  if (!q) return [];
  const key = await tmdbKey();
  const kind = options.kind ?? "any";
  const path = kind === "movie" ? "/search/movie" : kind === "tv" ? "/search/tv" : "/search/multi";
  const params = new URLSearchParams({ query: q, include_adult: "false", language: "en-US", page: "1" });
  if (options.year && kind === "movie") params.set("year", options.year);
  if (options.year && kind === "tv") params.set("first_air_date_year", options.year);
  const bearer = key.startsWith("eyJ");
  if (!bearer) params.set("api_key", key);
  const res = await fetch(`${TMDB_API}${path}?${params}`, {
    headers: bearer ? { Authorization: `Bearer ${key}`, accept: "application/json" } : { accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 401) throw new PosterArtNotConfigured();
  if (!res.ok) throw new Error(`TMDB search failed (${res.status})`);
  const data = (await res.json()) as { results?: TmdbItem[] };
  return (data.results ?? [])
    .map((r) => {
      const mediaType = (kind === "any" ? r.media_type : kind) as string | undefined;
      if (mediaType !== "movie" && mediaType !== "tv") return null;
      if (!r.poster_path) return null;
      const date = r.release_date || r.first_air_date || "";
      return {
        tmdbId: r.id,
        mediaType,
        title: r.title || r.name || "",
        year: date ? date.slice(0, 4) : null,
        posterUrl: `${TMDB_IMAGE_BASE}${r.poster_path}`,
      } as PosterResult;
    })
    .filter((r): r is PosterResult => Boolean(r))
    .slice(0, 18);
}

/** Search kind for a home-page type. */
export function kindForCategory(category: unknown): "movie" | "tv" | "any" {
  return category === "movie" ? "movie" : category === "tv" ? "tv" : "any";
}

/** Only TMDB image URLs may be saved as a poster. */
export function isTmdbPosterUrl(url: unknown): url is string {
  return typeof url === "string" && /^https:\/\/image\.tmdb\.org\/t\/p\/w\d+\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(url);
}

/* ---- Working out what a title really is ------------------------------- */

/** Bump to re-run the automatic lookup on titles that found no poster. */
export const POSTER_LOOKUP_VERSION = 2;

export interface IdentifiedTitle {
  kind: "movie" | "tv" | "unknown";
  /** The film's or series' official name (the series for an episode). */
  name: string | null;
  year: string | null;
  confidence: "high" | "medium" | "low";
  reason: string;
}

export const IDENTIFY_TITLE_SYSTEM = `You identify which film or TV series a video file comes from, so its official poster can be looked up. File names are often about the file, not the show: an episode title ("Pine Barrens"), a file export name, or a show name with codes and junk.

Use every clue: the title and file name, any show info, and above all the dialogue (character names, places, catchphrases). An episode belongs to its series: answer with the series name, not the episode. Answer with the official English name as listed on TMDB or IMDb, with the year of the film or of the series' first season when you know it.

Be honest about confidence: "high" when the clues clearly point to one title, "medium" when it is likely but not certain, "low" when you are guessing or it looks like original, sports, news or social footage with no film or series behind it. Never invent a title.

Reply with JSON only:
{"kind":"tv","name":"The Sopranos","year":"1999","confidence":"high","reason":"Episode title 'Pine Barrens'; dialogue names Paulie and Christopher"}`;

/** Ask Claude (via SporeLabs) which film or series this is. */
export async function identifyTitle(context: {
  title: string;
  originalName?: string;
  showInfo?: Record<string, unknown> | null;
  category?: string | null;
  dialogue?: string;
}): Promise<IdentifiedTitle> {
  const { SPORELABS_SONNET_MODEL, sporelabsChatCompletions } = await import("./sporelabs");
  const lines = [
    `Title in the app: ${context.title || "(none)"}`,
    context.originalName && context.originalName !== context.title ? `Original file name: ${context.originalName}` : null,
    context.showInfo && Object.keys(context.showInfo).length ? `Show info: ${JSON.stringify(context.showInfo)}` : null,
    context.category ? `Type chosen in the app: ${context.category}` : null,
    context.dialogue ? `Dialogue sample:\n${context.dialogue}` : "Dialogue: none available",
  ].filter(Boolean);
  const result = await sporelabsChatCompletions({
    model: SPORELABS_SONNET_MODEL,
    messages: [
      { role: "system", content: IDENTIFY_TITLE_SYSTEM },
      { role: "user", content: lines.join("\n\n") },
    ],
    maxTokens: 300,
    temperature: 0,
    timeoutMs: 20_000,
    attempts: 1,
  });
  return parseIdentifiedTitle(String(result.content ?? ""));
}

export function parseIdentifiedTitle(text: string): IdentifiedTitle {
  const fallback: IdentifiedTitle = { kind: "unknown", name: null, year: null, confidence: "low", reason: "" };
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return fallback;
  try {
    const raw = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 120) : null;
    const year = typeof raw.year === "string" && /^(19|20)\d{2}$/.test(raw.year) ? raw.year : typeof raw.year === "number" && raw.year > 1880 ? String(raw.year) : null;
    return {
      kind: raw.kind === "movie" || raw.kind === "tv" ? raw.kind : "unknown",
      name,
      year,
      confidence: raw.confidence === "high" || raw.confidence === "medium" ? raw.confidence : "low",
      reason: typeof raw.reason === "string" ? raw.reason.slice(0, 300) : "",
    };
  } catch {
    return fallback;
  }
}

/** Dialogue sample for identification: the opening and the middle, capped. */
export function dialogueSample(lines: Array<{ text: string }>, maxChars = 5000): string {
  if (lines.length === 0) return "";
  const pick = (from: number, budget: number) => {
    let out = "";
    for (let i = from; i < lines.length && out.length < budget; i++) out += `${lines[i].text.trim()}\n`;
    return out;
  };
  const opening = pick(0, maxChars * 0.6);
  const middle = pick(Math.floor(lines.length / 2), maxChars * 0.4);
  return `${opening}…\n${middle}`.slice(0, maxChars);
}

/**
 * Pick a poster for an identified title: an exact name match (with the year
 * when known), searching the identified kind first. Low confidence never picks.
 */
export function matchIdentified(id: IdentifiedTitle, results: PosterResult[]): PosterResult | null {
  if (!id.name || id.confidence === "low") return null;
  const byKind = id.kind === "unknown" ? results : results.filter((r) => r.mediaType === id.kind);
  const withYear = id.year ? confidentMatch(id.name, id.year, byKind) : null;
  if (withYear) return withYear;
  const exact = byKind.filter((r) => normalizeName(r.title) === normalizeName(id.name!));
  // Several exact names (remakes): trust the most popular only on high confidence
  if (exact.length === 1) return exact[0];
  if (exact.length > 1 && id.confidence === "high") return exact[0];
  return null;
}

/** A TMDB API GET with the configured key; null when TMDB isn't set up or the call fails. */
export async function tmdbGet<T>(path: string, params: Record<string, string> = {}): Promise<T | null> {
  let key: string;
  try {
    key = await tmdbKey();
  } catch {
    return null;
  }
  const q = new URLSearchParams({ language: "en-US", ...params });
  const bearer = key.startsWith("eyJ");
  if (!bearer) q.set("api_key", key);
  try {
    const res = await fetch(`${TMDB_API}${path}?${q}`, {
      headers: bearer ? { Authorization: `Bearer ${key}`, accept: "application/json" } : { accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}
