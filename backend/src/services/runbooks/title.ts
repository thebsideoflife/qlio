/**
 * Title runbooks: after a title's Story Map is built, one more read of its
 * script writes the runbook for that title — who it's about, which parts to
 * keep, and where every part should end so the viewer has to see the next
 * one. For an episode of a series, the series gets its own runbook first
 * (the cast, the format, what a cliffhanger looks like in this show), written
 * from the first episode read and shared by every episode after it.
 *
 * The goal behind every call: each part ends on a cliffhanger, so the cut
 * pulls viewers through the series and back to the full show.
 *
 * The model picks; code checks every id it returns against the Story Map and
 * drops anything that doesn't exist.
 */
import { callTool, renderScript, STORY_MAP_MODEL } from "../story-map/build";
import type { StoryMap } from "../story-map/types";
import { addVersion, createRunbook, findRunbook, getVersion } from "./store";
import type { CutSettings, RunbookEntry, RunbookScope, TitleGuide } from "./types";

export const TITLE_RUNBOOK_PROMPT_VERSION = "title-runbook-1.1.0";

/**
 * Settings every written runbook carries: the cliffhanger outranks length.
 * A hook break is worth three times what the general runbook gives it, the
 * title guide's own lines more still, and a few seconds over the aim costs
 * half as much.
 */
export const CLIFFHANGER_FIRST: Partial<CutSettings> = {
  guideCliffhangerBonus: 3,
  breakScores: {
    hook: 30,
    unitUnresolved: 6,
    unitResolved: 1,
    plain: 0,
    onCameraCut: 1,
    offCameraCutPenalty: 1,
    loudEnding: 1.5,
    nextOpensOnStoryPoint: 2,
    weakOpenerPenalty: 1,
    lengthCostPerSec: 0.01,
    perSceneCostSweep: [1, 3, 6, 10, 15],
  },
};

/** A series' episodes are condensed: 50–70% kept. */
export const SERIES_SETTINGS: Partial<CutSettings> = { ...CLIFFHANGER_FIRST, defaultLevel: 3 };

const GOAL = `## Why this cut exists

The cut is sold to the show's production team. They use it to drive viewers back to the full show, where the advertising revenue is. So the single most important thing is that every part ends on a cliffhanger: the viewer must want the next part badly enough to go and find it. A part that ends on a resolved beat is a viewer who stops watching.

A cliffhanger here means ending right before the answer: the moment the owner is about to snap, the keys are about to change hands, the punch is about to land, the police pull up, the secret is about to come out. The next part opens on the answer. Never invent tension the footage doesn't have; find the real moments, and there are usually more of them than you'd think.`;

const SERIES_SYSTEM = `You are the story editor who sets the house rules for re-cutting one TV series into short vertical parts. You read one full episode and write the series runbook every episode's cut will follow.

${GOAL}

## What to write

A short runbook in markdown (aim for 250–450 words), for an editor who has never seen the show:
- The format: how an episode is built (for example: two or three self-contained jobs, cases or customers, plus the recurring cast's own thread between them). Say what a "part" of an episode usually is.
- The leads: the recurring people the show is about, as the dialogue names them, and what each brings. These people are the through-line; keep their moments.
- What a cliffhanger looks like in this show, with the kinds of moments to end parts on.
- What can go when an episode is condensed to 50–70% of its runtime: the weaker of its self-contained parts may go whole; travel, repeated explanations and filler go first. Confrontations and fights run as they are, uncut.
- Ignore the opening titles, teasers, recaps and bumpers: the code handles them.

Use only names the dialogue gives. Call submit_series_runbook once.`;

const SERIES_TOOL = {
  name: "submit_series_runbook",
  description: "Submit the series runbook, once.",
  input_schema: {
    type: "object",
    required: ["name", "body"],
    properties: {
      name: { type: "string", description: "The show's name if the dialogue or show info gives it, else a short description, e.g. \"Repo crew series\"" },
      body: { type: "string", description: "The runbook, in markdown." },
    },
  },
};

const TITLE_SYSTEM = `You are the story editor who plans how one title is re-cut into short vertical parts that end on cliffhangers. You get the title's Story Map (its story units, with ids U1, U2…), its full script (sentence ids S1, S2…), and, for an episode of a series, the series runbook.

${GOAL}

## What to decide

1. focus: who this title is about, most important first, as the dialogue names them. Decide by the story: who drives it, who it happens to. Not by fame.
2. parts: the self-contained stretches of the title, in order, each as its first and last unit id. For a show built from jobs, cases or customers, each one is a part, and the recurring cast's stretches between them belong to the part they lead into. For a single story, use its storylines or acts. Every unit after the opening titles belongs to exactly one part.
   For each part: pull 1–5 (how strongly it pulls a viewer on: escalation, a real confrontation, a payoff worth waiting for, the leads at their best) and keep true or false. Keep the strongest. If the title has three or more parts and one is clearly weaker, drop it (keep false); if every part is strong, keep them all. Never drop the part that holds the title's ending. The cut aims to keep 50–70% of the runtime; coming in a little short is fine when the cliffhangers are strong.
3. cliffhangers: in the parts you keep, the sentences a part should end right before, because that sentence is the answer, the blow, the reveal, the reply everyone is waiting for. The next part opens on it. Each with why (a few words) and strength 1–5 (5: impossible not to watch the next part). Find at least one in every 90 seconds of kept story, including one within the first 90 seconds of the first kept part (after the opening titles), and more where the story is hot: confrontations are full of them. More is better than fewer; the code picks the ones that fit the part lengths. Only real ones: the line must be the answer, the blow or the reveal, not just any line.
4. mustKeep: units in the kept parts that the story can't lose (the setup a payoff needs, the moment a confrontation turns, the leads' best beat), each with why. A handful, not everything.
5. body: a short runbook in markdown (150–300 words) for the editor cutting this title: who it's about, which parts stay and which goes and why, where the best cliffhangers are, and anything that would break if removed.

Refer to units and sentences only by their ids. Call submit_title_runbook once.`;

const TITLE_TOOL = {
  name: "submit_title_runbook",
  description: "Submit this title's runbook, once.",
  input_schema: {
    type: "object",
    required: ["focus", "parts", "cliffhangers", "mustKeep", "body"],
    properties: {
      focus: {
        type: "array",
        items: { type: "object", required: ["name", "why"], properties: { name: { type: "string" }, why: { type: "string" } } },
      },
      parts: {
        type: "array",
        items: {
          type: "object",
          required: ["label", "firstUnit", "lastUnit", "pull", "keep", "why"],
          properties: {
            label: { type: "string", description: "A few words, e.g. \"The Beverly Hills salon Audi\"" },
            firstUnit: { type: "string" },
            lastUnit: { type: "string" },
            pull: { type: "integer", minimum: 1, maximum: 5 },
            keep: { type: "boolean" },
            why: { type: "string" },
          },
        },
      },
      cliffhangers: {
        type: "array",
        items: {
          type: "object",
          required: ["sentence", "why", "strength"],
          properties: { sentence: { type: "string" }, why: { type: "string" }, strength: { type: "integer", minimum: 1, maximum: 5 } },
        },
      },
      mustKeep: {
        type: "array",
        items: { type: "object", required: ["unit", "why"], properties: { unit: { type: "string" }, why: { type: "string" } } },
      },
      body: { type: "string" },
    },
  },
};

const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, "0")}`;

/** The Story Map as the runbook writer reads it: units with everything a cut decision needs. */
export function renderMapForRunbook(map: StoryMap): string {
  const lines: string[] = [];
  if (map.logline) lines.push(`Logline: ${map.logline}`);
  lines.push(`Kind: ${map.kind}${map.tone ? `; tone: ${map.tone}` : ""}; runtime ${mmss(map.duration)}`);
  if (map.characters.length) lines.push("", "Characters:", ...map.characters.map((c) => `- ${c.name}: ${c.description}`));
  if (map.storylines.length) lines.push("", "Storylines:", ...map.storylines.map((s) => `- ${s.id}: ${s.summary}`));
  if (map.ending?.summary) lines.push("", `Ending: ${map.ending.summary}`);
  lines.push("", "Units (id | sentences | time | role | storyline | contribution | strength | ends | title: summary | cut-before lines):");
  for (const u of map.units) {
    const cb = (u.cutBefore ?? []).map((c) => `${c.sentence} (${c.why})`).join("; ");
    lines.push(
      `${u.id} | ${u.first}–${u.last} | ${mmss(u.start)}–${mmss(u.end)} | ${u.role} | ${u.storyline ?? "-"} | ${u.contribution ?? "-"} | ${u.strength} | ${u.endsOn ?? "-"}${u.endsWith ? `: ${u.endsWith}` : ""} | ${u.title}: ${u.summary}${cb ? ` | ${cb}` : ""}`,
    );
  }
  const moments = map.moments.filter((m) => m.kind !== "quote");
  if (moments.length) lines.push("", "Moments:", ...moments.map((m) => `- ${m.sentence} (${mmss(m.time)}, ${m.kind}${m.storyPoint ? ", story point" : ""}): ${m.why}`));
  return lines.join("\n");
}

const str = (v: unknown, max = 400) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const clampInt = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

/**
 * The model's answer, checked against the map: ids that don't exist go,
 * parts are put in order and kept from overlapping, at least one part stays,
 * the part holding the ending stays, and cliffhangers or must-keeps inside a
 * dropped part go with it.
 */
export function normalizeGuide(raw: Record<string, unknown>, map: StoryMap): { guide: TitleGuide; repairs: string[] } {
  const repairs: string[] = [];
  const unitIdx = new Map(map.units.map((u, i) => [u.id, i]));
  const sIdx = new Map(map.sentences.map((s) => [s.id, s.index]));
  const unitOfSentence = (sid: string) => map.units.findIndex((u) => sIdx.get(u.first)! <= sIdx.get(sid)! && sIdx.get(sid)! <= sIdx.get(u.last)!);
  const up = (v: unknown) => str(v, 20).toUpperCase();

  const focus = (Array.isArray(raw.focus) ? raw.focus : [])
    .map((f) => ({ name: str((f as Record<string, unknown>)?.name, 80), why: str((f as Record<string, unknown>)?.why, 240) }))
    .filter((f) => f.name)
    .slice(0, 8);

  let parts = (Array.isArray(raw.parts) ? raw.parts : [])
    .map((p) => p as Record<string, unknown>)
    .map((p) => ({
      label: str(p.label, 80) || "Untitled part",
      firstUnit: up(p.firstUnit),
      lastUnit: up(p.lastUnit),
      keep: p.keep !== false,
      pull: clampInt(p.pull, 1, 5, 3),
      why: str(p.why, 300),
    }))
    .filter((p) => {
      const ok = unitIdx.has(p.firstUnit) && unitIdx.has(p.lastUnit) && unitIdx.get(p.firstUnit)! <= unitIdx.get(p.lastUnit)!;
      if (!ok) repairs.push(`Dropped part "${p.label}": its units don't exist or are out of order`);
      return ok;
    })
    .sort((a, b) => unitIdx.get(a.firstUnit)! - unitIdx.get(b.firstUnit)!);
  // No overlaps: a part starts after the one before it ends
  const cleaned: typeof parts = [];
  for (const p of parts) {
    const prev = cleaned[cleaned.length - 1];
    if (prev && unitIdx.get(p.firstUnit)! <= unitIdx.get(prev.lastUnit)!) {
      const next = unitIdx.get(prev.lastUnit)! + 1;
      if (next > unitIdx.get(p.lastUnit)!) {
        repairs.push(`Dropped part "${p.label}": it sat inside "${prev.label}"`);
        continue;
      }
      repairs.push(`"${p.label}" overlapped "${prev.label}"; it now starts at ${map.units[next].id}`);
      p.firstUnit = map.units[next].id;
    }
    cleaned.push(p);
  }
  parts = cleaned;
  // The part holding the ending stays; at least one part stays
  const endingSentence = map.ending?.sentence && sIdx.has(map.ending.sentence) ? map.ending.sentence : null;
  const endingUnit = endingSentence ? unitOfSentence(endingSentence) : map.units.length - 1;
  for (const p of parts) {
    if (!p.keep && unitIdx.get(p.firstUnit)! <= endingUnit && endingUnit <= unitIdx.get(p.lastUnit)!) {
      p.keep = true;
      repairs.push(`Kept "${p.label}": it holds the ending`);
    }
  }
  if (parts.length && parts.every((p) => !p.keep)) {
    const best = parts.reduce((a, b) => (b.pull > a.pull ? b : a));
    best.keep = true;
    repairs.push(`Kept "${best.label}": a cut needs at least one part`);
  }

  const droppedUnits = new Set<number>();
  for (const p of parts) if (!p.keep) for (let i = unitIdx.get(p.firstUnit)!; i <= unitIdx.get(p.lastUnit)!; i++) droppedUnits.add(i);

  const seen = new Set<string>();
  const cliffhangers = (Array.isArray(raw.cliffhangers) ? raw.cliffhangers : [])
    .map((c) => c as Record<string, unknown>)
    .map((c) => ({ sentence: up(c.sentence), why: str(c.why, 200), strength: clampInt(c.strength, 1, 5, 3) }))
    .filter((c) => {
      if (!sIdx.has(c.sentence) || sIdx.get(c.sentence) === 0) {
        repairs.push(`Dropped cliffhanger ${c.sentence || "(none)"}: no such sentence`);
        return false;
      }
      if (droppedUnits.has(unitOfSentence(c.sentence))) return false;
      if (seen.has(c.sentence)) return false;
      seen.add(c.sentence);
      return true;
    })
    .sort((a, b) => sIdx.get(a.sentence)! - sIdx.get(b.sentence)!)
    // The line itself, for people reading the runbook
    .map((c) => {
      const sen = map.sentences[sIdx.get(c.sentence)!];
      return { ...c, text: sen.text.slice(0, 200), time: Math.round(sen.start * 10) / 10 };
    });

  const mustKeep = (Array.isArray(raw.mustKeep) ? raw.mustKeep : [])
    .map((m) => m as Record<string, unknown>)
    .map((m) => ({ unit: up(m.unit), why: str(m.why, 200) }))
    .filter((m) => unitIdx.has(m.unit) && !droppedUnits.has(unitIdx.get(m.unit)!));

  return { guide: { focus, parts, cliffhangers, mustKeep }, repairs };
}

export interface TitleInfo {
  assetId: string;
  title: string;
  category?: string | null;
  showInfo?: Record<string, unknown> | null;
  /** The series' first title, when this is an episode (its own id for the first episode of a series). */
  seriesId?: string | null;
}

function factsBlock(t: TitleInfo): string {
  const lines = [`Title: ${t.title}`];
  if (t.category) lines.push(`Kind of title: ${t.category}`);
  if (t.showInfo && Object.keys(t.showInfo).length) lines.push(`Show info from the producer: ${JSON.stringify(t.showInfo)}`);
  return lines.join("\n");
}

/** A runbook a person wrote or edited is never replaced by a generated one; the generated one is saved beside it as a draft. */
async function liveIsGenerated(bucket: string, entry: RunbookEntry): Promise<boolean> {
  if (entry.liveVersion == null) return true;
  const v = await getVersion(bucket, entry.id, entry.liveVersion);
  return Boolean(v?.generated);
}

/** The series runbook, written from this episode when the series has none. */
export async function ensureSeriesRunbook(bucket: string, title: TitleInfo, map: StoryMap): Promise<{ entry: RunbookEntry; created: boolean; body: string } | null> {
  if (!title.seriesId) return null;
  const scope: RunbookScope = { kind: "series", value: title.seriesId };
  const existing = await findRunbook(bucket, "cut", scope);
  if (existing) {
    const v = existing.liveVersion != null ? await getVersion(bucket, existing.id, existing.liveVersion) : null;
    return { entry: existing, created: false, body: v?.body ?? "" };
  }
  const res = await callTool(
    SERIES_SYSTEM,
    `${factsBlock(title)}\n\n## The Story Map of one episode\n\n${renderMapForRunbook(map)}\n\n## Its script\n\n${renderScript(map.sentences)}`,
    SERIES_TOOL,
    4_000,
    200_000,
  );
  const body = str(res.input.body, 8_000);
  if (!body) throw new Error("The series runbook came back empty");
  const name = `${str(res.input.name, 80) || title.title} (series)`;
  const entry = await createRunbook(bucket, {
    name,
    job: "cut",
    scope,
    body,
    settings: SERIES_SETTINGS,
    note: `Written from ${title.title}'s script`,
    generated: { model: STORY_MAP_MODEL, promptVersion: TITLE_RUNBOOK_PROMPT_VERSION, storyMapCreatedAt: map.createdAt },
    publish: true,
  });
  return { entry, created: true, body };
}

export interface TitleRunbookResult {
  runbookId: string;
  version: number;
  live: boolean;
  series: { runbookId: string; created: boolean } | null;
  guide: TitleGuide;
  repairs: string[];
}

/** Writes (or rewrites) the runbook for one title from its Story Map. */
export async function writeTitleRunbook(bucket: string, title: TitleInfo, map: StoryMap): Promise<TitleRunbookResult> {
  const series = await ensureSeriesRunbook(bucket, title, map);
  const res = await callTool(
    TITLE_SYSTEM,
    [
      factsBlock(title),
      series?.body ? `## The series runbook\n\n${series.body}` : "",
      `## The Story Map\n\n${renderMapForRunbook(map)}`,
      `## The complete script\n\nOne sentence per line: id, start time, words.\n\n${renderScript(map.sentences)}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    TITLE_TOOL,
    8_000,
    280_000,
  );
  const { guide, repairs } = normalizeGuide(res.input, map);
  const body = str(res.input.body, 8_000) || "Follow the series and general runbooks; every part ends on a cliffhanger.";
  const generated = { model: STORY_MAP_MODEL, promptVersion: TITLE_RUNBOOK_PROMPT_VERSION, storyMapCreatedAt: map.createdAt };
  const scope: RunbookScope = { kind: "asset", value: title.assetId };
  const existing = await findRunbook(bucket, "cut", scope);
  const note = `Written from the script (${guide.parts.filter((p) => p.keep).length} of ${guide.parts.length} parts kept, ${guide.cliffhangers.length} cliffhangers)`;
  let entry: RunbookEntry;
  let live: boolean;
  if (!existing) {
    entry = await createRunbook(bucket, { name: title.title, job: "cut", scope, body, settings: CLIFFHANGER_FIRST, note, guide, generated, publish: true });
    live = true;
  } else {
    live = await liveIsGenerated(bucket, existing);
    entry = await addVersion(bucket, existing.id, { body, settings: CLIFFHANGER_FIRST, note: live ? note : `${note}; saved as a draft beside your edits`, guide, generated, publish: live });
  }
  const version = Math.max(...entry.versions.map((v) => v.version));
  return { runbookId: entry.id, version, live, series: series ? { runbookId: series.entry.id, created: series.created } : null, guide, repairs };
}
