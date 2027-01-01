/**
 * The credits facts a YouTube description needs, from the title's TMDB
 * match: name, year, genres, director (films) or creators (series). Looked up
 * once per title and stored on the asset as `titleFacts`; never throws.
 */
import { tmdbGet } from "../posterArt";

export const TITLE_FACTS_VERSION = 1;

export interface TitleFacts {
  version: number;
  ref: string | null;
  kind: "movie" | "tv" | null;
  name: string | null;
  year: string | null;
  genres: string[];
  /** Film directors, or a series' creators. */
  directors: string[];
  computedAt: string;
}

interface TmdbDetails {
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  genres?: Array<{ name?: string }>;
  created_by?: Array<{ name?: string }>;
  credits?: { crew?: Array<{ job?: string; name?: string }> };
}

export async function lookupTitleFacts(ref: string | null | undefined): Promise<TitleFacts> {
  const base: TitleFacts = { version: TITLE_FACTS_VERSION, ref: null, kind: null, name: null, year: null, genres: [], directors: [], computedAt: new Date().toISOString() };
  const m = /^(movie|tv)\/(\d+)$/.exec(ref ?? "");
  if (!m) return base;
  const kind = m[1] as "movie" | "tv";
  const d = await tmdbGet<TmdbDetails>(`/${kind}/${m[2]}`, kind === "movie" ? { append_to_response: "credits" } : {});
  if (!d) return { ...base, ref: ref!, kind };
  const date = kind === "movie" ? d.release_date : d.first_air_date;
  const people =
    kind === "movie"
      ? (d.credits?.crew ?? []).filter((c) => c.job === "Director").map((c) => c.name)
      : (d.created_by ?? []).map((c) => c.name);
  return {
    ...base,
    ref: ref!,
    kind,
    name: (kind === "movie" ? d.title : d.name) ?? null,
    year: date && /^\d{4}/.test(date) ? date.slice(0, 4) : null,
    genres: (d.genres ?? []).map((g) => g.name).filter((g): g is string => !!g),
    directors: [...new Set(people.filter((p): p is string => !!p))].slice(0, 2),
  };
}
