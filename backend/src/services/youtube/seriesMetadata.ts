/**
 * YouTube metadata for a title released as a numbered series of Shorts, by
 * Qlio's house rules ("YouTube Shorts metadata rules", Jan 2027):
 *
 *   Title        "Ep 7: Hook | Title Name": the hook about 25 characters, the
 *                whole about 60 (YouTube's limit is 100); no hashtags, no "Part #"
 *   Description  line 1: what happens, naming the character and the title (a
 *                famous line quoted); line 2: the actors in this episode, the
 *                director, year and genre (genre words vary across the series),
 *                "retold in vertical episodes by Qlio"; Ep 1 also gets the whole
 *                story. No links. Last line: the series' three hashtags.
 *   Hashtags     three, the same on every episode: title, genre, topic
 *   Tags         one set for the series: title (and with year), short forms,
 *                director with and without middle initial, the lead characters'
 *                names and their misspellings, one genre and one topic term
 *   Category     Film & Animation for films, Entertainment for TV
 *
 * Pure: every fact comes in; nothing is looked up here.
 */
import type { StoredSegmentMetadata } from "../../types/segment-metadata";
import type { TitleFacts } from "./titleFacts";

export const HOOK_TARGET = 25;
export const TITLE_TARGET = 60;

export interface SeriesPartInput {
  /** Episode number in the full cut. */
  part: number;
  sceneTitle: string;
  durationSec: number;
  /** Characters on screen in this episode (Story Map), in order of presence. */
  characters: string[];
  meta?: StoredSegmentMetadata;
}

export interface SeriesInput {
  titleName: string;
  facts: TitleFacts | null;
  /** Used when TMDB didn't say: the title's category in Qlio. */
  kindHint: "movie" | "tv";
  logline: string | null;
  cast: Array<{ character: string; performer: string | null }>;
  /** Misheard or alternate spellings of cast names (from the name check). */
  altSpellings: Array<{ from: string; to: string }>;
  leadCharacters: string[];
  /** Vertical cut: parts go up as Shorts, which stop at 3:00. */
  vertical: boolean;
  parts: SeriesPartInput[];
}

export interface BuiltPart {
  part: number;
  hook: string;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  checks: string[];
}

export interface BuiltSeries {
  hashtags: string[];
  tags: string[];
  categoryId: string;
  playlistTitle: string;
  parts: BuiltPart[];
}

const clean = (s: string) => s.replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
const noLinks = (s: string) => s.replace(/\b(?:https?:\/\/|www\.)\S+/gi, "").replace(/\s{2,}/g, " ").trim();
const pascal = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join("");

function joinAnd(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The first sentence of a text. */
function firstSentence(text: string): string {
  const t = clean(noLinks(text.replace(/#[\p{L}\p{N}_]+/gu, "")));
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  return (m ? m[1] : t).trim();
}

/** The hook: the scene's name, kept to about 25 characters at a word boundary. */
export function hookFor(sceneTitle: string, part: number): string {
  let h = clean(sceneTitle).replace(/^(scene|part|ep(isode)?)\s*\d+\s*[:.\-–]\s*/i, "");
  if (!h) return `Episode ${part}`;
  if (h.length <= HOOK_TARGET + 5) return h;
  const quoted = /^[“"]/.test(h);
  const bare = h.replace(/^[“"]|[”"]$/g, "");
  let cut = bare.slice(0, HOOK_TARGET + 1);
  cut = cut.slice(0, cut.lastIndexOf(" ") > 10 ? cut.lastIndexOf(" ") : cut.length).replace(/[,;:\-–]+$/, "");
  h = quoted ? `“${cut}…”` : `${cut}…`;
  return h;
}

export function episodeTitle(part: number, hook: string, titleName: string): string {
  const head = `Ep ${part}: ${hook}`;
  const full = `${head} | ${clean(titleName)}`;
  if (full.length <= 100) return full;
  // The title name is what phones lose first anyway
  const room = 100 - head.length - 4;
  return room > 8 ? `${head} | ${clean(titleName).slice(0, room).trimEnd()}…` : head.slice(0, 100);
}

function formWords(kind: "movie" | "tv", year: string | null): string[] {
  if (kind === "tv") return ["series", "show"];
  return year && Number(year) < 1985 ? ["classic", "movie"] : ["movie", "film"];
}

/** Drop single-letter middle initials: "George A. Romero" → "George Romero". */
const withoutInitial = (name: string) => name.replace(/\s+[A-Z]\.?(?=\s)/g, "").replace(/\s+/g, " ").trim();

export function seriesTags(input: SeriesInput, genreTerm: string | null, topicTerm: string | null): string[] {
  const t = clean(input.titleName);
  const year = input.facts?.year ?? null;
  const candidates = [
    t,
    year ? `${t} ${year}` : "",
    t.replace(/^the\s+/i, ""),
    t.replace(/\s+(of|the|a|and)\s+/gi, " "),
    t.replace(/\s+/g, ""),
    ...(input.facts?.directors ?? []).flatMap((d) => [d, withoutInitial(d)]),
    ...input.leadCharacters.slice(0, 3),
    ...input.altSpellings.map((a) => a.from),
    genreTerm ?? "",
    topicTerm ?? "",
  ];
  const out: string[] = [];
  const seen = new Set<string>();
  let used = 0;
  for (const raw of candidates) {
    const tag = clean(raw).replace(/[,"#]/g, "").toLowerCase().slice(0, 40);
    if (!tag || tag.length < 2 || seen.has(tag)) continue;
    const cost = tag.length + (tag.includes(" ") ? 2 : 0) + (out.length ? 1 : 0);
    if (used + cost > 500) break;
    out.push(tag);
    seen.add(tag);
    used += cost;
  }
  return out;
}

/** The series' topic: the theme its episodes share most, else its second genre. */
function seriesTopic(input: SeriesInput): string | null {
  const count = new Map<string, number>();
  for (const p of input.parts) {
    const themes = (p.meta?.tags as { theme?: unknown } | undefined)?.theme;
    const list = Array.isArray(themes) ? themes : typeof themes === "string" ? themes.split(",") : [];
    for (const th of list.slice(0, 2)) {
      const k = clean(String(th)).toLowerCase();
      if (k) count.set(k, (count.get(k) ?? 0) + 1);
    }
  }
  const top = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  return top ?? input.facts?.genres[1]?.toLowerCase() ?? null;
}

export function buildSeriesMetadata(input: SeriesInput): BuiltSeries {
  const titleName = clean(input.titleName) || "Untitled";
  const kind = input.facts?.kind ?? input.kindHint;
  const year = input.facts?.year ?? null;
  const genres = (input.facts?.genres ?? []).map((g) => g.toLowerCase());
  const forms = formWords(kind, year);
  const director = input.facts?.directors[0] ?? null;
  const topic = seriesTopic(input);
  const genreTag = genres[0] ? pascal(genres[0] === "horror" && forms[0] === "classic" ? "classic horror" : genres[0]) : kind === "tv" ? "TVSeries" : "Movie";
  const topicTag = topic ? pascal(topic) : pascal(forms[0]);
  const hashtags = [...new Set([`#${pascal(titleName)}`, `#${genreTag}`, `#${topicTag}`])];
  while (hashtags.length < 3) hashtags.push(kind === "tv" ? "#TVClips" : "#MovieClips");
  const genreTerm = genres[0] ? `${genres[0]} ${forms[1]}` : null;
  const tags = seriesTags({ ...input, titleName }, genreTerm, topic);
  const categoryId = kind === "tv" ? "24" : "1";
  const performerOf = (character: string) =>
    input.cast.find((c) => c.character.toLowerCase() === character.toLowerCase() && c.performer)?.performer ?? null;

  const parts: BuiltPart[] = input.parts.map((p, i) => {
    const hook = hookFor(p.sceneTitle, p.part);
    const title = episodeTitle(p.part, hook, titleName);

    // Line 1: what happens, naming the character and the title; a quoted line leads
    const pkg = p.meta?.aeo?.platforms?.youtube_shorts ?? p.meta?.aeo?.platforms?.youtube;
    const d = p.meta?.descriptions;
    let line1 = firstSentence(pkg?.description || d?.short || d?.two_sentences || d?.paragraph || "");
    if (!line1) line1 = `${p.characters[0] ?? "A new turn"} in ${titleName}.`;
    if (!line1.toLowerCase().includes(titleName.toLowerCase())) line1 = line1.replace(/[.!?]*$/, "") + ` in ${titleName}.`;
    const quote = /^[“"](.+?)[”"]$/.exec(clean(p.sceneTitle))?.[1];
    if (quote && !line1.toLowerCase().includes(quote.toLowerCase().replace(/[.!?]+$/, ""))) line1 = `“${quote.replace(/[.!?]*$/, "")}.” ${line1}`;

    // Line 2: this episode's actors, the credits, and where to start
    const actors = [...new Set(p.characters.map(performerOf).filter((a): a is string => !!a))].slice(0, 3);
    const genre = genres.length ? genres[i % genres.length] : null;
    const form = forms[i % forms.length];
    const work = [year, genre, form].filter(Boolean).join(" ");
    const what = director ? `${director}'s ${work}` : `the ${work}`;
    const ep1 = p.part === 1;
    const lead = actors.length ? `${joinAnd(actors)} ${actors.length === 1 ? "stars" : "star"} in ${what}` : `${what[0].toUpperCase()}${what.slice(1)}`;
    const line2 = `${lead}, retold in vertical episodes by Qlio. ${ep1 ? "Starting here with Ep 1." : "Start with Ep 1 in the playlist."}`;
    // Ep 1 carries the whole story in two or three sentences
    const story = ep1 && input.logline ? clean(noLinks(input.logline)).split(/(?<=[.!?])\s+/).slice(0, 3).join(" ") : "";

    const description = [line1, story, line2, hashtags.join(" ")].filter(Boolean).join("\n\n");
    return { part: p.part, hook, title, description, tags, categoryId, checks: [] };
  });

  // Checks: what the rules ask a person to catch before going public
  const hookSeen = new Map<string, number>();
  const descSeen = new Map<string, number>();
  for (const b of parts) {
    const k = b.hook.toLowerCase().replace(/[^a-z0-9]/g, "");
    hookSeen.set(k, (hookSeen.get(k) ?? 0) + 1);
    descSeen.set(b.description.split("\n\n")[0], (descSeen.get(b.description.split("\n\n")[0]) ?? 0) + 1);
  }
  for (const b of parts) {
    const src = input.parts.find((p) => p.part === b.part)!;
    if (b.hook.length > HOOK_TARGET + 5) b.checks.push(`Hook is ${b.hook.length} characters; aim for about ${HOOK_TARGET}`);
    if (b.title.length > TITLE_TARGET) b.checks.push(`Title is ${b.title.length} characters; phones show about 50, aim for ${TITLE_TARGET}`);
    if (b.title.length > 100) b.checks.push("Title is over YouTube's 100-character limit");
    if ((hookSeen.get(b.hook.toLowerCase().replace(/[^a-z0-9]/g, "")) ?? 0) > 1) b.checks.push("Another episode has the same hook");
    if ((descSeen.get(b.description.split("\n\n")[0]) ?? 0) > 1) b.checks.push("Another episode opens its description the same way");
    if (Buffer.byteLength(b.description, "utf8") > 5000) b.checks.push("Description is over 5,000 bytes");
    if (!input.facts?.year) b.checks.push("Release year unknown: check the credits");
    if (input.vertical && src.durationSec > 180.05) b.checks.push("Runs past 3:00, the Shorts limit");
  }

  return { hashtags, tags, categoryId, playlistTitle: titleName, parts };
}
