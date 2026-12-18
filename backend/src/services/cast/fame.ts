/**
 * Fame of the people playing a title's characters, for the character index.
 *
 * The performer comes from TMDB's cast list for the title the poster lookup
 * matched; fame is the Qlio Sentiment Runbook's fame index: the performer's
 * English Wikipedia article views over the last 12 full months, on a fixed
 * log scale where 10,000 views is 0 and 10 million is 100, so a score means
 * the same on every title. Cached per title in S3 (cast/{assetId}.json).
 */
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { tmdbGet } from "../posterArt";

const s3 = new S3Client({});
const CAST_VERSION = 1;
const UA = "Qlio/1.0 (https://qlio.ai; story analytics)";

export interface CastMember {
  /** The character as the Story Map names them. */
  character: string;
  performer: string | null;
  /** TMDB billing order (0 = top billed). */
  billing: number | null;
  views: number | null;
  /** 0–100, or null when we couldn't find the performer. */
  fame: number | null;
}

export interface CastFame {
  version: number;
  ref: string;
  computedAt: string;
  members: CastMember[];
}

interface TmdbCast {
  name: string;
  character?: string;
  order?: number;
  roles?: Array<{ character?: string }>;
}

const STOP = new Set(["mr", "mrs", "ms", "miss", "dr", "the", "and", "of", "de", "von", "van", "jr", "sr", "himself", "herself", "voice", "uncredited"]);
function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP.has(t));
}

/** The credit whose character name shares the most words with ours; top billing breaks ties. */
export function matchCredit(character: string, cast: TmdbCast[]): TmdbCast | null {
  const want = tokens(character);
  if (!want.length) return null;
  let best: { c: TmdbCast; score: number } | null = null;
  for (const c of cast) {
    const names = [c.character ?? "", ...(c.roles ?? []).map((r) => r.character ?? "")].join(" / ");
    const have = new Set(tokens(names));
    const score = want.filter((t) => have.has(t)).length;
    if (score === 0) continue;
    if (!best || score > best.score || (score === best.score && (c.order ?? 999) < (best.c.order ?? 999))) best = { c, score };
  }
  return best?.c ?? null;
}

/** Runbook fame index: (log10(views per year) − 4) / 3 × 100, clipped to 0–100. */
export function fameIndex(views: number): number {
  if (!(views > 0)) return 0;
  return Math.max(0, Math.min(100, Math.round(((Math.log10(views) - 4) / 3) * 100)));
}

async function wikiViews(name: string, filmTitle: string | null): Promise<number | null> {
  try {
    const sum = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(name.replace(/ /g, "_"))}`, {
      headers: { "User-Agent": UA, accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!sum.ok) return null;
    const page = (await sum.json()) as { type?: string; titles?: { canonical?: string; normalized?: string } };
    if (page.type === "disambiguation" || !page.titles?.canonical) return null;
    // A name that redirects to the film's own article counts as 0 (runbook)
    if (filmTitle && page.titles.normalized?.toLowerCase() === filmTitle.toLowerCase()) return 0;
    const now = new Date();
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)); // last day of the previous month
    const start = new Date(Date.UTC(end.getUTCFullYear() - 1, end.getUTCMonth() + 1, 1));
    const ymd = (d: Date) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
    const pv = await fetch(
      `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/${encodeURIComponent(page.titles.canonical)}/monthly/${ymd(start)}/${ymd(end)}`,
      { headers: { "User-Agent": UA, accept: "application/json" }, signal: AbortSignal.timeout(5000) },
    );
    if (!pv.ok) return null;
    const data = (await pv.json()) as { items?: Array<{ views?: number }> };
    return (data.items ?? []).reduce((s, i) => s + (i.views ?? 0), 0);
  } catch {
    return null;
  }
}

async function readCache(bucket: string, assetId: string): Promise<CastFame | null> {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: `cast/${assetId}.json` }));
    return JSON.parse(await res.Body!.transformToString()) as CastFame;
  } catch {
    return null;
  }
}

/**
 * Fame for each Story Map character, from cache when it still fits (same
 * TMDB title, same characters). Returns null when the title isn't matched
 * to TMDB. Never throws: fame is a nice-to-have on top of the story.
 */
export async function castFame(
  bucket: string,
  assetId: string,
  tmdbRef: string | null | undefined,
  characters: string[],
  filmTitle: string | null,
): Promise<CastFame | null> {
  if (!tmdbRef || !/^(movie|tv)\/\d+$/.test(tmdbRef) || characters.length === 0) return null;
  const cached = await readCache(bucket, assetId);
  if (
    cached &&
    cached.version === CAST_VERSION &&
    cached.ref === tmdbRef &&
    characters.every((c) => cached.members.some((m) => m.character === c))
  ) {
    return cached;
  }
  const [kind, id] = tmdbRef.split("/");
  const credits = await tmdbGet<{ cast?: TmdbCast[] }>(kind === "tv" ? `/tv/${id}/aggregate_credits` : `/movie/${id}/credits`);
  if (!credits?.cast?.length) return null;
  const cast = credits.cast.slice(0, 60);
  const performers = new Map<string, Promise<number | null>>();
  const members: CastMember[] = await Promise.all(
    characters.map(async (character) => {
      const credit = matchCredit(character, cast);
      if (!credit) return { character, performer: null, billing: null, views: null, fame: null };
      if (!performers.has(credit.name)) performers.set(credit.name, wikiViews(credit.name, filmTitle));
      const views = await performers.get(credit.name)!;
      return { character, performer: credit.name, billing: credit.order ?? null, views, fame: views === null ? null : fameIndex(views) };
    }),
  );
  const result: CastFame = { version: CAST_VERSION, ref: tmdbRef, computedAt: new Date().toISOString(), members };
  try {
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: `cast/${assetId}.json`, Body: JSON.stringify(result), ContentType: "application/json" }));
  } catch (err) {
    console.warn("[cast] could not cache fame:", err);
  }
  return result;
}
