/**
 * Story Map prompts. Kept in code as first-class artifacts, versioned with
 * STORY_MAP_PROMPT_VERSION and stamped on every map.
 */
import { MOMENT_KINDS, UNIT_CONTRIBUTIONS, UNIT_FEELS, UNIT_ROLES } from "./types";

export const STORY_MAP_PROMPT_VERSION = "story-map-1.4.0";

const UNIT_DEFINITION = `## What a story unit is

A unit is the smallest stretch that plays as a complete piece to someone who walks in at its first line: one situation, with the same people in the same place and time, that raises something and lands it (or deliberately leaves it hanging).

A new unit starts when the situation changes:
- the scene moves: a new place, a jump in time, a different set of people talking
- the conversation turns to a different matter, even in the same room, and the earlier matter has landed
- a long silence carries the story somewhere else (marked in the script as [no dialogue for …])

Do not split a unit:
- in the middle of an exchange: a question and its answer, a setup and its punchline, an accusation and the reply belong together
- right before a sentence that only makes sense with what came before it ("He said what?", "So that's it.", an answer to a question you cut off)
- just because a different person speaks

Length depends on the kind of video:
- Scripted film and TV: usually 30 seconds to 3 minutes. A long scene with several beats becomes several units, split where one beat has landed and the next begins.
- Sports: one play or one sequence per unit (an at-bat or a pitching duel, a possession, a drive, a rally, a goal with its replays and reaction), usually 15 seconds to 2 minutes. Dead time, commentary chatter and ad reads are their own short units, never glued onto a play.
- Talk, interviews, documentaries, creator videos: one topic or one question-and-answer per unit, usually 30 seconds to 3 minutes.
- Anything over 4 minutes must be one truly unbroken beat; otherwise split it.

The first sentence of a unit should be a line a viewer can enter on. If the only possible boundary forces a unit to open on a line that depends on the previous unit, still make the split.

## Ground rules

- Refer to sentences only by their ids (S1, S2, …). Never write a timestamp: code works out every time from the ids.
- Use only names the dialogue gives. If someone is never named, describe them ("the detective", "her father"). If the show info names the series, you may use it, but do not supply character or place names from your own knowledge of the show.`;

/** Pass 1: the whole script, the boundaries and the big picture. Short output. */
export const STORY_STRUCTURE_SYSTEM = `You are a story editor. You read the full dialogue of a video once, closely, and break it into the story units an editor would cut it into. Your units are used for every cut made from this video afterwards: condensed versions, recaps, promos, social clips. A wrong boundary here becomes a broken clip later, so boundaries matter more than anything else.

${UNIT_DEFINITION}

## Your answer

Units are in order and together cover every sentence from the first to the last, each sentence in exactly one unit. Opening silence belongs to the first unit, trailing silence to the last.

For each unit give only its first and last sentence ids and a title: five words or fewer, concrete, the action and who or where ("Tony confronts the doctor"), never "Scene 3". Details come later in a second pass.

Also give the big picture: a logline, the kind of video, its tone, the characters (as the dialogue names them), the storylines ("A" is the main one), and how it ends.

Storylines: "A" is the main one. When the video is built from several self-contained cases (a repo show's jobs, a case-of-the-week, customers in a shop, makeovers, rescues), each case is its own storyline (A, B, C… in the order they first appear), and the recurring cast's own thread between cases (their banter, their relationship, their running joke) is one more storyline. Each storyline's summary names who it is about.

Judge how much padding the video has, as keepLevel (1–5): how much a viewer would lose if it were re-cut as a microseries. 1: tightly written, almost nothing can go (most classic TV drama, auteur films). 2: slow entrances, walks and transitions can go (classic features, procedurals). 3: whole side plots could go (serial soaps, ensemble dramas). 4: lots of repetition and filler (most reality TV). 5: built to fill airtime, only the main arc matters. Judge this video, not its genre.

Mark the structure, by the sentence where each part starts:
- acts: the large movements (Act 1, Act 2, Act 3 for a film or a drama; for sports, the periods or innings; for talk and documentary, the major parts). Two to five of them.
- chapters: the named stretches a viewer would recognise, with a short title of five words or fewer and one sentence of summary. In a mystery where a character goes by several names, each name can be a chapter; in a game, a run of play; in a documentary, each case or topic. Usually three to eight.

Call submit_structure once.`;

/** Pass 2: details for a run of units, read closely. */
export const STORY_DETAIL_SYSTEM = `You are a story editor filling in the details of story units that were already cut from a video's script. You get the big picture of the whole video, then the script of a run of units, each marked with its id, plus a few lines of context on either side.

${UNIT_DEFINITION}

## Fields per unit

- summary: one or two sentences on what happens and why it matters to the story
- who: the people in it; where: the place, if the dialogue makes it clear, else null
- storyline: which storyline it advances, by id. Null only for credits, recaps, previews and bumpers; travel or banter between cases belongs to the recurring cast's storyline
- role: one of ${UNIT_ROLES.join(", ")}
- standalone 1–5: 5 means a stranger would follow it and feel the payoff; 1 means it is meaningless out of context
- strength 1–5: how compelling it is to watch. Be candid: a dull unit gets a low score; producers rely on the scores to choose.
- hook: the best line in the unit to open a clip on (a sentence id inside the unit), or null; payoff: the sentence where it lands, or null
- spoiler: true if it gives away a twist, a death, a reveal or the ending
- needsVisual: true if the dialogue alone doesn't carry it (action, a montage, a reaction that matters)
- feel: how it plays to a viewer, one of ${UNIT_FEELS.join(", ")}: warm (charm, romance, affection), funny, tense (danger, suspense, conflict), provocative (a shock, a twist, a revelation that unsettles), dark (death, grief, menace), low_key (setup, exposition, transition)
- notes: anything an editor must know (for example, that it opens on a line that depends on the previous unit), or null
- contribution: what it does for the story, one of ${UNIT_CONTRIBUTIONS.join(", ")}. core: the main story can't be followed without it. supporting: it deepens a character or a storyline that pays off. connective: travel, entrances, exits, transitions, repeated information. detour: a side plot or gag that sets nothing up. plumbing: credits, recaps, previews, ad bumpers. Judge by what it sets up, pays off or changes, never by its energy: a quiet unit can be core (the clue, the theft, the love scene).
- endsOn: "unresolved" if the unit ends with something left open (a question unanswered, a threat hanging, a reveal about to land, a situation in motion), "resolved" if it lands. Don't invent tension the scene doesn't have. endsWith: a few words on what is left open, or how it lands.
- cutBefore: the sentences in this unit a scene could end right before, because the next line is the answer, the reveal, the name, the reply everyone is waiting for. Cut right before the answer, not after it. Each with a short why. Usually zero to three per unit; only real ones.
- quotes: up to three lines worth a scene title: a question, an accusation, a threat, a reveal, a striking line. Each is the sentence id and the exact words, copied character for character from that sentence (a run of words from it is fine; no rewording). Not filler, not greetings.
- opener: "strong" if the unit's first line is one a viewer can enter on and is hooked by (a question, an accusation, a demand, a reveal, a name), "weak" if it opens on a greeting, filler, logistics or a line that depends on what came before.

Also list the moments in these units anyone cutting this video should know: hooks, quotable lines, reveals, laughs, cliffhangers, and every death (kind "death"). Mark storyPoint true on the few moments the story can't be followed without: a clue, a reveal, a turn, a death that changes things. Roughly one every five minutes, not more.

Call submit_unit_details once, with every unit you were given.`;

const CHARACTERS = {
  type: "array",
  items: {
    type: "object",
    required: ["name", "description"],
    properties: { name: { type: "string" }, description: { type: "string" }, firstSentence: { type: ["string", "null"] } },
  },
};

export const STORY_STRUCTURE_TOOL = {
  name: "submit_structure",
  description: "Submit the units and the big picture, once.",
  input_schema: {
    type: "object",
    required: ["logline", "kind", "tone", "characters", "storylines", "units", "ending", "acts", "chapters"],
    properties: {
      logline: { type: "string", description: "One sentence: what this video is." },
      kind: {
        type: "string",
        enum: ["scripted_drama", "scripted_comedy", "reality", "documentary", "sports", "news", "talk", "creator", "music", "other"],
      },
      tone: { type: "string", description: "A few words." },
      characters: CHARACTERS,
      storylines: {
        type: "array",
        items: { type: "object", required: ["id", "summary"], properties: { id: { type: "string" }, summary: { type: "string" } } },
      },
      units: {
        type: "array",
        items: {
          type: "object",
          required: ["first", "last", "title"],
          properties: {
            first: { type: "string", description: "First sentence id, e.g. S12" },
            last: { type: "string", description: "Last sentence id (inclusive)" },
            title: { type: "string" },
          },
        },
      },
      ending: { type: ["object", "null"], properties: { summary: { type: "string" }, sentence: { type: ["string", "null"] } } },
      acts: {
        type: "array",
        items: {
          type: "object",
          required: ["label", "first"],
          properties: { label: { type: "string" }, first: { type: "string", description: "Sentence id where it starts" } },
        },
      },
      keepLevel: {
        type: "object",
        required: ["level", "why"],
        properties: { level: { type: "integer", minimum: 1, maximum: 5 }, why: { type: "string" } },
      },
      chapters: {
        type: "array",
        items: {
          type: "object",
          required: ["title", "first"],
          properties: {
            title: { type: "string" },
            summary: { type: "string" },
            first: { type: "string", description: "Sentence id where it starts" },
          },
        },
      },
    },
  },
};

export const STORY_DETAIL_TOOL = {
  name: "submit_unit_details",
  description: "Submit the details of every unit you were given, once.",
  input_schema: {
    type: "object",
    required: ["units", "moments"],
    properties: {
      units: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "summary", "who", "role", "standalone", "strength", "spoiler", "needsVisual", "feel", "contribution", "endsOn", "cutBefore", "quotes", "opener"],
          properties: {
            id: { type: "string", description: "The unit id you were given, e.g. U7" },
            summary: { type: "string" },
            who: { type: "array", items: { type: "string" } },
            where: { type: ["string", "null"] },
            storyline: { type: ["string", "null"] },
            role: { type: "string", enum: UNIT_ROLES },
            standalone: { type: "integer", minimum: 1, maximum: 5 },
            strength: { type: "integer", minimum: 1, maximum: 5 },
            hook: { type: ["string", "null"] },
            payoff: { type: ["string", "null"] },
            spoiler: { type: "boolean" },
            needsVisual: { type: "boolean" },
            feel: { type: "string", enum: UNIT_FEELS },
            notes: { type: ["string", "null"] },
            contribution: { type: "string", enum: UNIT_CONTRIBUTIONS },
            endsOn: { type: "string", enum: ["unresolved", "resolved"] },
            endsWith: { type: "string" },
            cutBefore: {
              type: "array",
              items: { type: "object", required: ["sentence", "why"], properties: { sentence: { type: "string" }, why: { type: "string" } } },
            },
            quotes: {
              type: "array",
              items: { type: "object", required: ["sentence", "text"], properties: { sentence: { type: "string" }, text: { type: "string" } } },
            },
            opener: { type: "string", enum: ["strong", "weak"] },
          },
        },
      },
      moments: {
        type: "array",
        items: {
          type: "object",
          required: ["sentence", "kind", "why"],
          properties: {
            sentence: { type: "string" },
            kind: { type: "string", enum: MOMENT_KINDS },
            why: { type: "string" },
            storyPoint: { type: "boolean" },
          },
        },
      },
    },
  },
};
