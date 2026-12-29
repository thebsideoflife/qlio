/**
 * Cast names the transcription misheard ("Louis" for Luis, "Freud" for Froy).
 *
 * The cast list (TMDB performers and the Story Map's characters) is the truth.
 * A cheap model looks at the capitalised words in the transcript that aren't
 * on it and says which are mishearings of a cast name; code checks every
 * answer against the list and the transcript before anything changes.
 * Fixes are written into the transcript (the original kept beside it as
 * `.original.json`) and the Story Map, so captions, the script, exports and
 * every later read get them. Timing never changes, so word edits keep working.
 */
import { CopyObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { sporelabsChatText, SPORELABS_HAIKU_MODEL } from "../sporelabs";

const s3 = new S3Client({});
export const NAME_FIXES_VERSION = 2;

export interface NameFix {
  from: string;
  to: string;
  count: number;
}

const core = (v: string) => v.replace(/^[^\p{L}]+/u, "").replace(/(['’]s)?[^\p{L}]*$/u, "");
const isCapitalised = (w: string) => /^\p{Lu}\p{Ll}/u.test(w);

/** Capitalised words in the transcript, most frequent first, with a line each heard in. */
export function nameCandidates(words: Array<{ value: string }>, known: Set<string>, limit = 80) {
  const counts = new Map<string, { count: number; context: string }>();
  words.forEach((w, i) => {
    const c = core(w.value);
    if (c.length < 3 || !isCapitalised(c) || known.has(c.toLowerCase())) return;
    const hit = counts.get(c);
    if (hit) hit.count++;
    else counts.set(c, { count: 1, context: words.slice(Math.max(0, i - 6), i + 7).map((x) => x.value).join(" ") });
  });
  return [...counts.entries()]
    .filter(([, v]) => v.count >= 2)
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, limit)
    .map(([word, v]) => ({ word, ...v }));
}

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/**
 * A mishearing sounds like the name: same first letter, and either close in
 * spelling (Louis/Luis) or the same consonants up front (Freud/Froy). Stops a
 * model from "fixing" one person into another (Tony is not Lou).
 */
export function soundsAlike(from: string, to: string): boolean {
  const a = from.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");
  const b = to.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");
  if (!a || !b || a[0] !== b[0]) return false;
  if (editDistance(a, b) <= Math.max(1, Math.floor(Math.min(a.length, b.length) * 0.4))) return true;
  const skel = (w: string) => w[0] + w.slice(1).replace(/[aeiouyhw]/g, "");
  const sa = skel(a);
  const sb = skel(b);
  const [short, long] = sa.length <= sb.length ? [sa, sb] : [sb, sa];
  return short.length >= 2 && long.startsWith(short);
}

/** Every first name, surname and nickname on the cast list, lowercased. */
export function nameTokens(names: string[]): Set<string> {
  const out = new Set<string>();
  for (const n of names) {
    for (const t of n.split(/[\s"“”'‘’()/,.-]+/)) if (t.length >= 2) out.add(t.toLowerCase());
  }
  return out;
}

/**
 * Keep an answer only if the fix is a real name on the list (or the short
 * form of one: "Froy" for Froylan), differs from the word, and the word is
 * not itself someone on the list.
 */
export function validFixes(
  answers: Array<{ from?: unknown; to?: unknown }>,
  candidates: Array<{ word: string; count: number }>,
  tokens: Set<string>,
): NameFix[] {
  const byWord = new Map(candidates.map((c) => [c.word, c.count]));
  const out: NameFix[] = [];
  for (const a of answers) {
    const from = typeof a.from === "string" ? a.from.trim() : "";
    const to = typeof a.to === "string" ? a.to.trim() : "";
    if (!from || !to || from === to || !byWord.has(from)) continue;
    if (tokens.has(from.toLowerCase())) continue;
    if (to.split(/\s+/).length > 1 || !/^\p{Lu}[\p{L}'’-]+$/u.test(to)) continue;
    const t = to.toLowerCase();
    const onList = tokens.has(t) || [...tokens].some((k) => k.length > t.length && k.startsWith(t) && t.length >= 3);
    if (!onList || !soundsAlike(from, to)) continue;
    if (out.some((f) => f.from === from)) continue;
    out.push({ from, to, count: byWord.get(from)! });
  }
  return out;
}

/** Fix whole words in free text ("Louis and Sonia" → "Luis and Sonia"). */
export function fixText(text: string, fixes: Map<string, string>): string {
  if (!fixes.size) return text;
  return text.replace(/\p{L}[\p{L}'’-]*/gu, (w) => {
    const bare = w.replace(/['’]s$/u, "");
    const to = fixes.get(bare);
    return to ? to + w.slice(bare.length) : w;
  });
}

/** Apply to every string in a stored JSON file (transcript words, Story Map text). */
export function fixJson(node: unknown, fixes: Map<string, string>): unknown {
  if (typeof node === "string") return fixText(node, fixes);
  if (Array.isArray(node)) return node.map((n) => fixJson(n, fixes));
  if (node && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      // Timing, ids and keys are never touched
      out[k] = typeof v === "string" && /^(id|key|.*Id|.*Key|.*Url|language|sourceLanguage|model|version)$/.test(k) ? v : fixJson(v, fixes);
    }
    return out;
  }
  return node;
}

export async function askForFixes(params: {
  title: string;
  names: string[];
  candidates: Array<{ word: string; count: number; context: string }>;
}): Promise<Array<{ from?: unknown; to?: unknown }>> {
  if (!params.candidates.length || !params.names.length) return [];
  const text = await sporelabsChatText({
    model: SPORELABS_HAIKU_MODEL,
    system:
      "You check a speech-to-text transcript of a TV show or film for misheard cast names. You are given the real cast and character names, and capitalised words from the transcript that are not on that list, each with a line it was heard in. Say which of those words are the transcription mishearing one of the real names (for example 'Louis' for Luis, 'Freud' for Froy). Only include a word when the line makes it clear a person on the list is meant and it sounds like their name. Ordinary words, places, brands and other people are not mishearings. Answer with JSON only: {\"fixes\":[{\"from\":\"<word exactly as given>\",\"to\":\"<the real name as people say it, one word>\"}]}. An empty list is a fine answer.",
    user: `Title: ${params.title}\n\nReal names:\n${params.names.map((n) => `- ${n}`).join("\n")}\n\nWords from the transcript (times heard, a line):\n${params.candidates
      .map((c) => `- ${c.word} (${c.count}): "${c.context}"`)
      .join("\n")}`,
    maxTokens: 800,
    temperature: 0,
    json: true,
    timeoutMs: 60_000,
  });
  try {
    const parsed = JSON.parse(text.replace(/^```(?:json)?|```$/g, "").trim()) as { fixes?: unknown };
    return Array.isArray(parsed.fixes) ? (parsed.fixes as Array<{ from?: unknown; to?: unknown }>) : [];
  } catch {
    return [];
  }
}

function splitS3(uri: string) {
  const [, , bucket, ...rest] = uri.split("/");
  return { bucket, key: rest.join("/") };
}

async function readJson(bucket: string, key: string): Promise<unknown | null> {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return JSON.parse(await res.Body!.transformToString());
  } catch {
    return null;
  }
}

const originalKey = (key: string) => key.replace(/\.json$/, "") + ".original.json";

/**
 * Write the fixed transcript to a new file and return its s3:// URL (the CDN
 * caches by path, so rewriting the same file would leave Studio on the old
 * words while exports read the new ones). The transcription's own file is
 * never changed; with no fixes the title goes back to it. Fixes are also
 * written into the Story Map.
 */
export async function writeNameFixes(params: {
  /** The transcription's own file (s3://…), as transcribed. */
  baseUrl: string;
  storyMap?: { bucket: string; key: string };
  fixes: NameFix[];
}): Promise<string> {
  const { bucket, key } = splitS3(params.baseUrl);
  // An earlier version rewrote the file in place and kept the original beside it: put it back
  const legacy = originalKey(key);
  const hasLegacy = await s3
    .send(new HeadObjectCommand({ Bucket: bucket, Key: legacy }))
    .then(() => true)
    .catch(() => false);
  if (hasLegacy) {
    await s3.send(new CopyObjectCommand({ Bucket: bucket, Key: key, CopySource: `${bucket}/${encodeURIComponent(legacy).replace(/%2F/g, "/")}` }));
  }
  const source = await readJson(bucket, hasLegacy ? legacy : key);
  if (source == null) throw new Error("could not read the transcript");
  const map = new Map(params.fixes.map((f) => [f.from, f.to]));
  let url = params.baseUrl;
  if (map.size) {
    const fixedKey = key.replace(/[^/]+$/, "") + `names-${Date.now()}.json`;
    await s3.send(
      new PutObjectCommand({ Bucket: bucket, Key: fixedKey, Body: JSON.stringify(fixJson(source, map)), ContentType: "application/json" }),
    );
    url = `s3://${bucket}/${fixedKey}`;
  }
  if (params.storyMap) {
    // Fixes always apply to the map as it was built (kept beside it), so an undo comes out of the map too
    const sm = params.storyMap;
    const mapOrig = originalKey(sm.key);
    let current = await readJson(sm.bucket, mapOrig);
    if (!current) {
      current = await readJson(sm.bucket, sm.key);
      if (current && map.size) {
        await s3.send(new PutObjectCommand({ Bucket: sm.bucket, Key: mapOrig, Body: JSON.stringify(current), ContentType: "application/json" }));
      }
    }
    if (current && (map.size || (await readJson(sm.bucket, mapOrig)))) {
      await s3.send(
        new PutObjectCommand({
          Bucket: params.storyMap.bucket,
          Key: params.storyMap.key,
          Body: JSON.stringify(fixJson(current, map)),
          ContentType: "application/json",
        }),
      );
    }
  }
  return url;
}
