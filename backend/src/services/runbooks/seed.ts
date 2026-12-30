/**
 * The first Cut runbook, distilled from the Qlio EDL Runbook v1.9 (scene
 * timing, keep levels, breaks, scene starts, titles, story points) and the
 * Qlio Metadata Runbook v1.2 Step 5 (scene descriptions). Only the rules that
 * change the output are carried over. Written to storage the first time
 * runbooks are listed; from then on it is edited as data.
 */
import type { CutSettings } from "./types";

export const DEFAULT_CUT_SETTINGS: CutSettings = {
  scene: { min: 50, max: 190, aim: 120 },
  openingScenes: [
    { min: 45, max: 75, aim: 60, hookWeight: 3 },
    { min: 50, max: 90, aim: 70, hookWeight: 2 },
    { min: 60, max: 100, aim: 80, hookWeight: 1.5 },
  ],
  firstHookWithinSec: 10,
  leadInMaxSec: 1,
  minBreakGapSec: 0.35,
  dropDeadAirUpToSec: 3,
  handleBeforeLineSec: 0.4,
  handleAfterLineSec: 0.3,
  keepLevels: [
    { level: 1, name: "Everything", blurb: "Only credits, recaps and dead air go", min: 0.95, max: 1 },
    { level: 2, name: "Tighten", blurb: "Trims slow entrances, walks and transitions", min: 0.8, max: 0.9 },
    { level: 3, name: "Condense", blurb: "Drops side plots", min: 0.5, max: 0.7 },
    { level: 4, name: "Distill", blurb: "Keeps only what changes the story", min: 0.2, max: 0.4 },
    { level: 5, name: "Re-author", blurb: "Just the main arc, for padded formats", min: 0.05, max: 0.15 },
  ],
  suggestedLevel: { movie: 2, tv: 2, documentary: 2, social: 4, sports: 4, other: 2 },
  breakScores: {
    hook: 10,
    unitUnresolved: 5,
    unitResolved: 2,
    plain: 0,
    onCameraCut: 1,
    offCameraCutPenalty: 1,
    loudEnding: 1.5,
    nextOpensOnStoryPoint: 2,
    weakOpenerPenalty: 1,
    lengthCostPerSec: 0.02,
    perSceneCostSweep: [1, 3, 6, 10],
  },
  openingHookOverrunSec: 15,
};

export const DEFAULT_CUT_BODY = `# Qlio Cut Runbook

What this cut is: the whole title re-cut as a microseries of short scenes, in story order, where each scene is one continuous clip and ends on a reason to play the next one. How much of the title is kept is set by the keep level. The code proposes the breaks; you review them like an editor would and move any that are wrong, saying why.

## Keep levels

How much is kept depends on how much padding the title has, not on its genre.

1. **Everything** (95–100%). Only credits, recaps, previews and dead air go. Tightly written titles.
2. **Tighten** (80–90%). Connective tissue goes: establishing shots, long walks, slow entrances and exits, lingering transitions. Classic features, procedurals.
3. **Condense** (50–70%). Whole side plots go. Serialised soaps and ensemble dramas.
4. **Distill** (20–40%). Repetition and filler go; keep only beats that change the situation. Most reality.
5. **Re-author** (5–15%). Only the main arc survives. Formats built to fill airtime.

Judge what goes by what it contributes to the story, never by its energy or mood. For each stretch, ask what it sets up, pays off or changes. A quiet, low-energy stretch can hold the most important story in the title (a love scene, the theft, the clue). Conflict and confrontation hold attention; never cut them because they are unpleasant. Before cutting anything, check whether a later scene depends on something in it: a name, a place, a prop.

**Story points are kept.** Dropping one needs a written reason (nothing later depends on it, or keeping it breaks an opening scene).

## Rules that always hold

1. Never cut mid-sentence, and never between two halves of one speaker's thought.
2. Cut on a camera cut inside a pause. With no camera cut, a pause edit is allowed but is flagged.
3. Every scene is one continuous clip. Removal happens only between scenes.
4. Do not manufacture tension. Where the source ends a scene on a real punchline or a calm moment, keep it.
5. Do not invent a resolution. If the source ends unresolved, so does the cut.
6. Scenes stay in story order.

## Where scenes end: the breaks

- **Cut right before the answer, not after it.** If a beat runs "…and then X happened", end the scene just before X and open the next scene on it. The answer is usually the strongest opening for the next scene.
- Good breaks: an unanswered question, a threat left hanging, a reveal about to land, a situation still in motion.
- A break near a loud moment, or just before a story point, is a bonus; a dialogue cliffhanger still outranks it.
- The last scene ends where the story ends and needs no hook.
- If no real cliffhanger exists inside a scene's window, take the strongest break there is and say so. Never manufacture one.

## Where scenes start

Every boundary is two decisions: where one scene ends, and separately where the next begins.

- Open on a dramatic line whenever possible: a question, an accusation, a demand, a threat, a reveal, a name, or the answer to the previous scene's cliffhanger. Avoid opening on greetings, filler ("Okay." "So…"), logistics, or a line that trails off.
- If the first line after the break is weak, look ahead about 10–15 seconds for a stronger one, but only skip material the viewer doesn't need (keep the previous cliffhanger's payoff, names, locations, who is in the room).
- Never open partway through a line, on the second half of a thought, or on a reply whose question was cut.
- The first line begins within about 1 second of the scene's start, unless a longer lead-in earns its place: an establishing shot of a new place or time, visual action that is itself the story, a performance, an on-screen caption a later scene needs. Give the reason.

## Scene length

- Standard scenes run 1–3 minutes, plus or minus 10 seconds (50 s to 3:10). The producer's "longest scene" setting lowers the top.
- **The first three scenes win or lose the viewer**, so they are shorter: Scene 1 0:45–1:15, Scene 2 0:50–1:30, Scene 3 1:00–1:40.
- Scene 1 opens on the earliest strong moment that makes sense without setup, and its first hook lands within 10 seconds (ideally 5).
- Scenes 2 and 3 open on the answer to the previous break, or another strong line.
- Each of the first three ends on unresolved tension. A hook may run up to 15 seconds over the window; past that, keep to the window and flag the weaker break.

## Titles

- Number scenes in running order.
- Title by the hook, stakes or turn, not a summary: "Nobody Leaves This Room", not "The Investigation".
- Keep names short and punchy: seven words at most, best at three to six.
- Default to a verbatim line spoken inside the scene, in quotation marks and title case. A contiguous run of words from a longer line is fine; reordering, paraphrase and added words are not. Prefer lines with tension or a reveal. Never use the same quote twice.
- Only when a scene has no usable line (no dialogue, or only filler) use an unquoted descriptive title.

## Scene descriptions

Descriptions make someone press play. Open on the scene's opening line or what its lead-in establishes; build the stakes with this scene's specifics; end on the same unresolved tension the scene ends on, stopping just before the answer. Never say how the scene comes out, never imply danger the scene doesn't contain, and never give away the answer that opens the next scene.
`;
