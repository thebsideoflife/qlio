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
