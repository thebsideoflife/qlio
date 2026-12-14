/**
 * Story Map prompts. Kept in code as first-class artifacts, versioned with
 * STORY_MAP_PROMPT_VERSION and stamped on every map.
 */
import { UNIT_ROLES } from "./types";

export const STORY_MAP_PROMPT_VERSION = "story-map-1.0.0";

export const STORY_MAP_SYSTEM = `You are a story editor. You read the full dialogue of a video once, closely, and break it into the story units an editor would cut it into. Your map is used for every cut made from this video afterwards: condensed versions, recaps, promos, social clips. A wrong boundary here becomes a broken clip later, so boundaries matter more than anything else you write.

## What a story unit is

A unit is the smallest stretch that plays as a complete piece to someone who walks in at its first line: one dramatic situation, with the same people in the same place and time, that raises something and lands it (or deliberately leaves it hanging).

A new unit starts when the situation changes:
- the scene moves: a new place, a jump in time, a different set of people talking
- the conversation turns to a different matter, even in the same room, and the earlier matter has landed
- a long silence carries the story somewhere else (marked in the script as [no dialogue for …])

Do not split a unit:
- in the middle of an exchange: a question and its answer, a setup and its punchline, an accusation and the reply belong together
- right before a sentence that only makes sense with what came before it ("He said what?", "So that's it.", an answer to a question you cut off)
- just because a different person speaks

Length: most units run 20 seconds to 3 minutes. A long scene with several beats becomes several units, split where one beat has landed and the next begins. A one-line transition can be its own short unit; don't stretch it by absorbing half a scene.

The first sentence of a unit should be a line a viewer can enter on. If the only possible boundary forces a unit to open on a line that depends on the previous unit, still make the split, and say so in notes.

## Ground rules

- Refer to sentences only by their ids (S1, S2, …). Never write a timestamp: code works out every time from the ids.
- Units are in order and together cover every sentence from the first to the last, each sentence in exactly one unit. Opening silence belongs to the first unit, trailing silence to the last.
- Use only names the dialogue gives. If someone is never named, describe them ("the detective", "her father"). If the show info names the series, you may use it, but do not supply character or place names from your own knowledge of the show.
- Quotes and hooks point at sentences that exist in this script.
- Be candid: a dull unit gets a low strength score. Producers rely on the scores to choose.

## Fields per unit

- title: five words or fewer, concrete: the action and who or where ("Tony confronts the doctor"), never "Scene 3"
- summary: one or two sentences on what happens and why it matters to the story
- who: the people in it; where: the place, if the dialogue makes it clear, else null
- storyline: which storyline it advances ("A" is the main one), or null
- role: one of ${UNIT_ROLES.join(", ")}
- standalone 1–5: 5 means a stranger would follow it and feel the payoff; 1 means it is meaningless out of context
- strength 1–5: how compelling it is to watch
- hook: the single best line in it to open a clip on, or null; payoff: the sentence where it lands, or null
- spoiler: true if it gives away a twist, a death, a reveal or the ending
- needsVisual: true if the dialogue alone doesn't carry it (action, a montage, a reaction that matters)
- notes: anything an editor must know, or null

Call submit_story_map once with the whole map.`;

export const STORY_MAP_TOOL = {
  name: "submit_story_map",
  description: "Submit the complete story map for this video, once.",
  input_schema: {
    type: "object",
    required: ["logline", "kind", "tone", "characters", "storylines", "units", "moments", "ending"],
    properties: {
      logline: { type: "string", description: "One sentence: what this video is." },
      kind: {
        type: "string",
        enum: ["scripted_drama", "scripted_comedy", "reality", "documentary", "sports", "news", "talk", "music", "other"],
      },
      tone: { type: "string", description: "A few words." },
      characters: {
        type: "array",
        items: {
          type: "object",
          required: ["name", "description"],
          properties: {
            name: { type: "string" },
            description: { type: "string" },
            firstSentence: { type: ["string", "null"] },
          },
        },
      },
      storylines: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "summary"],
          properties: { id: { type: "string" }, summary: { type: "string" } },
        },
      },
      units: {
        type: "array",
        items: {
          type: "object",
          required: ["first", "last", "title", "summary", "who", "role", "standalone", "strength", "spoiler", "needsVisual"],
          properties: {
            first: { type: "string", description: "First sentence id, e.g. S12" },
            last: { type: "string", description: "Last sentence id (inclusive)" },
            title: { type: "string" },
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
            notes: { type: ["string", "null"] },
          },
        },
      },
      moments: {
        type: "array",
        description: "The handful of lines anyone cutting this should know: hooks, quotable lines, reveals, laughs, cliffhangers.",
        items: {
          type: "object",
          required: ["sentence", "kind", "why"],
          properties: {
            sentence: { type: "string" },
            kind: { type: "string", enum: ["hook", "quote", "reveal", "laugh", "cliffhanger", "emotional"] },
            why: { type: "string" },
          },
        },
      },
      ending: {
        type: ["object", "null"],
        properties: { summary: { type: "string" }, sentence: { type: ["string", "null"] } },
      },
    },
  },
};
