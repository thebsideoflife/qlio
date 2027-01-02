/**
 * The cut planner: the runbook's microseries cut, done in code.
 *
 *  1. Keep level: the range is a ceiling and a floor, not a number to reach.
 *     What doesn't serve the story always goes (plumbing, detours, weak
 *     filler); what earns its place stays. Over the ceiling, the weakest
 *     moments go until it fits; under the floor, the best dropped story comes
 *     back (never filler). Anywhere in between, the cut stays where the story
 *     lands. Units holding a story point never go.
 *  2. Scene 1 opens on the earliest strong moment.
 *  3. Breaks: every pause between two sentences is a candidate, scored by the
 *     runbook (a break right before an answer is the hook). Dynamic
 *     programming picks the set of breaks that scores best with every scene
 *     inside its window; Scenes 1–3 have their own shorter windows and their
 *     closing hooks count more. The per-scene cost is swept and the best
 *     sweep kept.
 *  4. Openings: a weak first line is skipped to the unit's hook when nothing
 *     needed is skipped.
 *  5. Titles: a verbatim line from the scene, never reused.
 * Every number comes from the runbook's settings.
 */
import type { CutSettings, TitleGuide } from "../runbooks/types";
import { isVerbatim, quoteWords, titleCase } from "../story-map/quotes";
import type { Sentence } from "../story-map/sentences";
import type { StoryMap, StoryUnit, UnitContribution } from "../story-map/types";

export type BreakKind = "hook" | "unresolved" | "resolved" | "plain" | "end";

export interface PlannedScene {
  start: number;
  end: number;
  title: string;
  quoted: boolean;
  /** First and last sentence inside the scene. */
  opening: string | null;
  closing: string | null;
  endsOn: BreakKind;
  endsWhy: string | null;
  leadIn: number;
  leadInReason: string | null;
  flags: string[];
  units: string[];
}

export interface CutPlan {
  level: number;
  levelName: string;
  range: [number, number];
  sourceDuration: number;
  keptSeconds: number;
  retained: number;
  scenes: PlannedScene[];
  dropped: Array<{ unit: string; title: string; seconds: number; why: string }>;
  trims: Array<{ start: number; end: number; why: string }>;
  storyPoints: { kept: number; total: number; analyticsApplied: boolean };
  /** The title guide's calls, as applied. */
  guide: { applied: boolean; droppedParts: string[]; keptParts: string[]; cliffhangersUsed: number; cliffhangers: number } | null;
  hookCoverage: { breaks: number; onHook: number; unresolved: number };
  firstHookSec: number | null;
  sweep: Array<{ perSceneCost: number; scenes: number; hookShare: number; misses: number }>;
  perSceneCost: number;
  notes: string[];
}

export interface PlanInput {
  map: StoryMap;
  cuts: number[];
  loudness?: number[] | null;
  settings: CutSettings;
  level: number;
  /** The producer's "longest scene" (seconds); the runbook adds its ±10 s. */
  longestScene?: number | null;
  /** The title runbook's read: parts to drop, units to keep, cliffhanger lines. */
  guide?: TitleGuide | null;
  /** Internal: extra share to aim for when a first pass lost some to trims. */
  aimBoost?: number;
}

interface Window {
  min: number;
  max: number;
  aim: number;
  weight: number;
}

/** Scene windows after the producer's longest-scene setting. */
export function sceneWindows(settings: CutSettings, longestScene?: number | null): { opening: Window[]; standard: Window } {
  const capMax = longestScene && longestScene > 0 ? longestScene + 10 : Infinity;
  const fit = (w: { min: number; max: number; aim: number }, weight: number): Window => {
    const max = Math.min(w.max, capMax);
    const min = Math.min(w.min, max * 0.6);
    const aim = Math.min(Math.max(w.aim, min), max === w.max ? w.aim : (min + max) / 2);
    return { min, max, aim, weight };
  };
  return {
    opening: settings.openingScenes.map((w) => fit(w, w.hookWeight)),
    standard: fit(settings.scene, 1),
  };
}

const CLASS_ORDER: UnitContribution[] = ["plumbing", "connective", "detour", "supporting", "core"];

function contributionOf(u: StoryUnit): UnitContribution {
  if (u.contribution) return u.contribution;
  if (u.role === "credits" || u.role === "recap" || u.role === "tease") return "plumbing";
  if (u.role === "aside") return "detour";
  return u.strength >= 4 ? "core" : "supporting";
}

/** Which classes a level may drop. Plumbing always goes. */
function droppable(level: number): UnitContribution[] {
  if (level <= 1) return ["plumbing"];
  if (level === 2) return ["plumbing", "connective", "detour"];
  return ["plumbing", "connective", "detour", "supporting"];
}

function lowerBound(arr: number[], x: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Plan the cut. When trims after the keep stage leave it under the level's
 * floor (openings skipped to the hook, dead air, breaks moved to pauses), plan
 * again with the floor raised by what was lost. A cut inside the range is
 * left where the story put it.
 */
export function planCut(input: PlanInput): CutPlan {
  let plan = planCutOnce(input);
  const lvl = input.settings.keepLevels.find((l) => l.level === input.level);
  if (!lvl || lvl.level <= 1) return plan;
  let boost = 0;
  for (let k = 0; k < 2 && plan.retained < lvl.min - 0.005; k++) {
    boost += lvl.min - plan.retained;
    const again = planCutOnce({ ...input, aimBoost: boost });
    if (again.retained <= plan.retained + 0.005 || again.retained > lvl.max + 0.01) break;
    plan = again;
  }
  return plan;
}

function planCutOnce(input: PlanInput): CutPlan {
  const { map, settings } = input;
  const S = map.sentences;
  const duration = map.duration;
  const cuts = [...input.cuts].sort((a, b) => a - b);
  const notes: string[] = [];
  const levels = settings.keepLevels;
  const lvl = levels.find((l) => l.level === input.level) ?? levels[Math.min(1, levels.length - 1)];
  // Narrative over quantity: the range is a ceiling and a floor, never a target. Drops stop at the
  // ceiling; refills stop at the floor (raised by whatever a first pass lost to trims after it).
  const ceiling = lvl.max;
  const floor = Math.min(lvl.max, lvl.min + Math.max(0, input.aimBoost ?? 0));
  /** Material that doesn't serve the story goes at any share: plumbing, detours, weak filler. */
  const servesStory = (u: StoryUnit, c: UnitContribution) => c === "core" || (c !== "plumbing" && c !== "detour" && u.strength >= 3);

  const sIndex = new Map(S.map((s) => [s.id, s.index]));
  const unitOf: number[] = new Array(S.length).fill(0);
  map.units.forEach((u, ui) => {
    for (let i = sIndex.get(u.first)!; i <= sIndex.get(u.last)!; i++) unitOf[i] = ui;
  });
  const cutBefore = new Map<number, string>();
  for (const u of map.units) for (const c of u.cutBefore ?? []) {
    const i = sIndex.get(c.sentence);
    if (i !== undefined) cutBefore.set(i, c.why);
  }
  // The title guide's cliffhanger lines: the strongest breaks there are
  const guide = input.guide ?? null;
  const guideStrength = new Map<number, number>();
  for (const c of guide?.cliffhangers ?? []) {
    const i = sIndex.get(c.sentence);
    if (i === undefined || i === 0) continue;
    cutBefore.set(i, c.why);
    guideStrength.set(i, Math.max(guideStrength.get(i) ?? 0, Math.min(5, Math.max(1, c.strength))));
  }
  const storyPointIdx = new Set<number>();
  for (const m of map.moments) if (m.storyPoint) {
    const i = sIndex.get(m.sentence);
    if (i !== undefined) storyPointIdx.add(i);
  }
  const analyticsApplied = map.units.some((u) => u.contribution) && storyPointIdx.size > 0;
  if (!analyticsApplied) notes.push("This Story Map predates the cut fields (story points, cliffhangers, quotes); rebuild it for the full runbook.");
  const hookIdx = new Set<number>([...cutBefore.keys(), ...storyPointIdx]);
  for (const u of map.units) {
    if (u.hook) hookIdx.add(sIndex.get(u.hook)!);
    if (u.opener === "strong") hookIdx.add(sIndex.get(u.first)!);
  }
  for (const m of map.moments) if (m.kind === "hook" || m.kind === "reveal" || m.kind === "cliffhanger") {
    const i = sIndex.get(m.sentence);
    if (i !== undefined) hookIdx.add(i);
  }

  // ---- 1. Keep level: which units stay ------------------------------------
  const keep = map.units.map(() => true);
  const unitHasStoryPoint = map.units.map((u) => {
    for (let i = sIndex.get(u.first)!; i <= sIndex.get(u.last)!; i++) if (storyPointIdx.has(i)) return true;
    return false;
  });
  const unitSec = (u: StoryUnit) => Math.max(0, u.outerEnd - u.outerStart);
  let kept = map.units.reduce((s, u) => s + unitSec(u), 0);
  const dropped: CutPlan["dropped"] = [];
  const unitIdx = new Map(map.units.map((u, i) => [u.id, i]));
  const mustKeep = new Set<number>();
  for (const m of guide?.mustKeep ?? []) {
    const i = unitIdx.get(m.unit);
    if (i !== undefined) mustKeep.add(i);
  }
  // A unit holding one of the guide's cliffhanger lines stays while the cut is inside its keep range;
  // past the range the weakest of them may go (see below), so a dense cliffhanger list can't freeze the cut
  const cliffUnit = new Map<number, number>();
  for (const [i, strength] of guideStrength) {
    const ui = unitOf[i];
    cliffUnit.set(ui, Math.max(cliffUnit.get(ui) ?? 0, strength));
  }
  const droppedParts: string[] = [];
  const keptParts: string[] = [];
  for (const part of guide?.parts ?? []) {
    const a = unitIdx.get(part.firstUnit);
    const b = unitIdx.get(part.lastUnit);
    if (a === undefined || b === undefined || b < a) continue;
    if (part.keep) {
      keptParts.push(part.label);
      continue;
    }
    let any = false;
    for (let i = a; i <= b; i++) {
      if (!keep[i] || mustKeep.has(i)) continue;
      keep[i] = false;
      kept -= unitSec(map.units[i]);
      dropped.push({ unit: map.units[i].id, title: map.units[i].title, seconds: Math.round(unitSec(map.units[i])), why: `dropped with "${part.label}": ${part.why}` });
      any = true;
    }
    if (any) droppedParts.push(part.label);
  }
  if (droppedParts.length) notes.push(`Following the title runbook: dropped ${droppedParts.map((p) => `"${p}"`).join(", ")}.`);
  const allowed = droppable(lvl.level);
  const candidates = map.units
    .map((u, i) => ({ u, i, c: contributionOf(u) }))
    .filter((x) => keep[x.i] && allowed.includes(x.c) && !unitHasStoryPoint[x.i] && !mustKeep.has(x.i) && !cliffUnit.has(x.i))
    .sort((a, b) => CLASS_ORDER.indexOf(a.c) - CLASS_ORDER.indexOf(b.c) || a.u.strength - b.u.strength || a.u.standalone - b.u.standalone);
  // A drop must not strand a kept stretch too short to be a scene (scenes never join across a drop)
  const strands = (i: number) => {
    const span = (from: number, to: number) => {
      let sec = 0;
      for (let k = from; k <= to; k++) sec += unitSec(map.units[k]);
      return sec;
    };
    let lo = i;
    while (lo > 0 && keep[lo - 1]) lo--;
    let hi = i;
    while (hi < map.units.length - 1 && keep[hi + 1]) hi++;
    const left = i > lo ? span(lo, i - 1) : null;
    const right = i < hi ? span(i + 1, hi) : null;
    const isOpening = !keep.slice(0, lo).some(Boolean);
    const minLeft = isOpening ? settings.openingScenes[0]?.min ?? settings.scene.min : settings.scene.min;
    return (left !== null && left < minLeft) || (right !== null && right < settings.scene.min);
  };
  for (const { u, i, c } of candidates) {
    if (servesStory(u, c) && kept / duration <= ceiling) continue;
    if (c !== "plumbing" && strands(i)) continue;
    // Level 5 keeps the main storyline only; below it, supporting material goes before core
    keep[i] = false;
    kept -= unitSec(u);
    dropped.push({ unit: u.id, title: u.title, seconds: Math.round(unitSec(u)), why: `${c}${u.endsWith ? `: ${u.endsWith}` : ""}` });
  }
  if (lvl.level >= 5 && kept / duration > ceiling) {
    for (const [i, u] of map.units.entries()) {
      if (!keep[i] || unitHasStoryPoint[i] || mustKeep.has(i) || (u.storyline ?? "A") === "A") continue;
      if (kept / duration <= ceiling) break;
      keep[i] = false;
      kept -= unitSec(u);
      dropped.push({ unit: u.id, title: u.title, seconds: Math.round(unitSec(u)), why: `outside the main storyline` });
    }
  }
  // Still over the level's range: supporting units, then the weakest cliffhanger units, then (with a
  // title guide) the weakest kept part, as long as two stay. Story points and must-keeps never go.
  if (kept / duration > lvl.max && lvl.level > 1) {
    const extra = map.units
      .map((u, i) => ({ u, i, c: contributionOf(u) }))
      .filter((x) => keep[x.i] && !unitHasStoryPoint[x.i] && !mustKeep.has(x.i) && (x.c === "supporting" || (cliffUnit.has(x.i) && x.c !== "core")))
      .sort((a, b) => (cliffUnit.get(a.i) ?? 0) - (cliffUnit.get(b.i) ?? 0) || a.u.strength - b.u.strength);
    for (const { u, i, c } of extra) {
      if (kept / duration <= ceiling) break;
      if (strands(i)) continue;
      keep[i] = false;
      kept -= unitSec(u);
      dropped.push({ unit: u.id, title: u.title, seconds: Math.round(unitSec(u)), why: `${c}, to reach ${lvl.name}` });
    }
  }
  if (guide && kept / duration > lvl.max) {
    const endIdx = map.units.length - 1;
    const keptGuideParts = (guide.parts ?? [])
      .map((p) => ({ p, a: unitIdx.get(p.firstUnit), b: unitIdx.get(p.lastUnit) }))
      .filter((x): x is { p: TitleGuide["parts"][number]; a: number; b: number } => x.a !== undefined && x.b !== undefined && x.p.keep)
      .filter((x) => map.units.slice(x.a, x.b + 1).some((_, k) => keep[x.a + k]));
    if (keptGuideParts.length >= 3) {
      const weakest = keptGuideParts
        .filter((x) => x.b < endIdx) // never the part holding the ending
        .sort((a, b) => a.p.pull - b.p.pull)[0];
      if (weakest) {
        for (let i = weakest.a; i <= weakest.b; i++) {
          if (!keep[i] || mustKeep.has(i)) continue;
          keep[i] = false;
          kept -= unitSec(map.units[i]);
          dropped.push({ unit: map.units[i].id, title: map.units[i].title, seconds: Math.round(unitSec(map.units[i])), why: `dropped with "${weakest.p.label}" (the weakest part) to reach ${lvl.name}` });
        }
        droppedParts.push(weakest.p.label);
        notes.push(`Keeping every part ran over ${lvl.name}, so "${weakest.p.label}" (pull ${weakest.p.pull}/5) went too.`);
      }
    }
  }
  // Last resort, when the whole title reads as core (reality shows often do): the weakest core units go,
  // never story points, must-keeps, strong cliffhangers or the ending
  if (kept / duration > lvl.max && lvl.level > 1) {
    const endingUnit = map.ending?.sentence && sIndex.has(map.ending.sentence) ? unitOf[sIndex.get(map.ending.sentence)!] : map.units.length - 1;
    const weakCore = map.units
      .map((u, i) => ({ u, i }))
      .filter(({ u, i }) => keep[i] && contributionOf(u) === "core" && !unitHasStoryPoint[i] && !mustKeep.has(i) && (cliffUnit.get(i) ?? 0) < 4 && i !== endingUnit)
      .sort((a, b) => a.u.strength - b.u.strength || (cliffUnit.get(a.i) ?? 0) - (cliffUnit.get(b.i) ?? 0) || a.u.standalone - b.u.standalone);
    let n = 0;
    for (const { u, i } of weakCore) {
      if (kept / duration <= ceiling) break;
      if (strands(i)) continue;
      keep[i] = false;
      kept -= unitSec(u);
      n++;
      dropped.push({ unit: u.id, title: u.title, seconds: Math.round(unitSec(u)), why: `the weakest core moments go to reach ${lvl.name} (strength ${u.strength})` });
    }
    if (n) notes.push(`Everything left was core story, so the ${n} weakest core moment${n === 1 ? "" : "s"} went to reach ${lvl.name}.`);
  }
  if (kept / duration > lvl.max + 0.02 && lvl.level > 1) {
    notes.push(`Dropping everything the level allows still keeps ${Math.round((kept / duration) * 100)}%: the rest is core story. Reaching ${lvl.name} would mean cutting story points or core units.`);
  }

  // ---- 1b. Refill: only under the floor, the best dropped story comes back ----
  // Story that earns its place, best first (core before supporting, then strength), preferring units
  // that join kept story (no new islands). Never filler: plumbing, detours and weak units stay out.
  // Parts the title runbook dropped come back only when the cut sits under the range.
  if (kept / duration < floor && dropped.length) {
    const byGuide = (why: string) => why.startsWith("dropped with");
    const back = dropped
      .map((d) => ({ d, i: unitIdx.get(d.unit)! }))
      .filter((x) => x.i !== undefined && !keep[x.i] && servesStory(map.units[x.i], contributionOf(map.units[x.i])))
      .sort((a, b) => {
        const ua = map.units[a.i];
        const ub = map.units[b.i];
        const touches = (i: number) => (keep[i - 1] ? 1 : 0) + (keep[i + 1] ? 1 : 0);
        return (
          Number(byGuide(a.d.why)) - Number(byGuide(b.d.why)) ||
          CLASS_ORDER.indexOf(contributionOf(ub)) - CLASS_ORDER.indexOf(contributionOf(ua)) ||
          ub.strength - ua.strength ||
          touches(b.i) - touches(a.i)
        );
      });
    let restored = 0;
    for (const { d, i } of back) {
      if (kept / duration >= floor) break;
      const sec = unitSec(map.units[i]);
      if ((kept + sec) / duration > lvl.max) continue;
      if (byGuide(d.why) && kept / duration >= lvl.min) continue;
      keep[i] = true;
      kept += sec;
      restored++;
      dropped.splice(dropped.indexOf(d), 1);
    }
    if (restored) notes.push(`Added back the ${restored} strongest dropped story moment${restored === 1 ? "" : "s"} to reach the ${Math.round(lvl.min * 100)}% floor.`);
  }

  // ---- 2. Runs of kept sentences -----------------------------------------
  const runs: Array<[number, number]> = [];
  for (let i = 0; i < S.length; i++) {
    if (!keep[unitOf[i]]) continue;
    const last = runs[runs.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else runs.push([i, i]);
  }
  if (runs.length === 0) {
    return emptyPlan(lvl, duration, dropped, notes, analyticsApplied, storyPointIdx.size, guide ? { applied: true, droppedParts, keptParts, cliffhangersUsed: 0, cliffhangers: guideStrength.size } : null);
  }
  const trims: CutPlan["trims"] = [];

  // Scene 1 opens on the earliest strong moment that needs no setup
  {
    const [a, b] = runs[0];
    const first = S[a];
    const firstHook = [...hookIdx].filter((i) => i >= a && i <= b).sort((x, y) => x - y)[0];
    if (firstHook !== undefined && S[firstHook].start - first.start > settings.firstHookWithinSec) {
      const skipped = S[firstHook].start - first.start;
      let safe = skipped <= 45;
      for (let i = a; i < firstHook && safe; i++) if (storyPointIdx.has(i) || cutBefore.has(i)) safe = false;
      if (safe) {
        trims.push({ start: S[a].start, end: S[firstHook].start, why: "Scene 1 opens on its first hook; the lines before it set nothing up that a later scene needs" });
        runs[0][0] = firstHook;
      }
    }
  }

  // ---- 3. Candidate breaks and their scores -------------------------------
  const B = settings.breakScores;
  const cutIn = (lo: number, hi: number): number | null => {
    const k = lowerBound(cuts, lo);
    return k < cuts.length && cuts[k] <= hi ? cuts[k] : null;
  };
  const lastCutIn = (lo: number, hi: number): number | null => {
    const k = lowerBound(cuts, hi + 1e-6) - 1;
    return k >= 0 && cuts[k] >= lo ? cuts[k] : null;
  };
  /** Where a scene can end after sentence i, given the next thing that must not be cut into. */
  const outPoint = (i: number, hi: number): { t: number; clean: boolean } => {
    const end = S[i].end;
    const c = cutIn(end, Math.min(hi, end + 2));
    if (c !== null) return { t: c, clean: true };
    return { t: Math.min(hi, end + settings.handleAfterLineSec), clean: false };
  };
  /** Where a scene can start before sentence i, no earlier than lo. */
  const inPoint = (i: number, lo: number): { t: number; clean: boolean; reason: string | null } => {
    const line = S[i].start;
    const unit = map.units[unitOf[i]];
    if (unit.needsVisual && sIndex.get(unit.first) === i && line - lo > settings.dropDeadAirUpToSec) {
      const c = cutIn(lo, line) ?? lo;
      return { t: c, clean: true, reason: "a no-dialogue stretch the unit needs on screen" };
    }
    const c = lastCutIn(Math.max(lo, line - settings.leadInMaxSec), line);
    if (c !== null) return { t: c, clean: true, reason: null };
    return { t: Math.max(lo, line - settings.handleBeforeLineSec), clean: false, reason: null };
  };

  // Loudness: is the 30 s before t in the top quartile of the title?
  const loud = input.loudness && input.loudness.length > 30 ? input.loudness : null;
  let loudEnding = (_t: number) => false;
  if (loud) {
    const prefix = [0];
    for (const v of loud) prefix.push(prefix[prefix.length - 1] + (Number.isFinite(v) ? v : -90));
    const mean30 = (t: number) => {
      const b = Math.min(loud.length, Math.max(1, Math.round(t)));
      const a = Math.max(0, b - 30);
      return (prefix[b] - prefix[a]) / Math.max(1, b - a);
    };
    const all: number[] = [];
    for (let t = 30; t <= loud.length; t += 5) all.push(mean30(t));
    all.sort((x, y) => x - y);
    const q3 = all[Math.floor(all.length * 0.75)] ?? Infinity;
    loudEnding = (t: number) => mean30(t) >= q3;
  }
  const opensOnStoryPoint = (inT: number) => {
    for (const i of storyPointIdx) if (S[i].start >= inT && S[i].start <= inT + 10) return true;
    return false;
  };

  interface Node {
    run: number;
    /** Break between sentence `after` and the next kept one (−1 for a run start). */
    after: number;
    next: number;
    out: number;
    inn: number;
    score: number;
    kind: BreakKind;
    why: string | null;
    flags: string[];
    leadInReason: string | null;
  }
  const scoreBreak = (i: number, j: number, out: { t: number; clean: boolean }, inn: { t: number; clean: boolean }) => {
    let kind: BreakKind = "plain";
    let why: string | null = null;
    if (cutBefore.has(j)) {
      kind = "hook";
      why = cutBefore.get(j)!;
    } else if (unitOf[i] !== unitOf[j] || j !== i + 1) {
      const u = map.units[unitOf[i]];
      kind = u.endsOn === "unresolved" ? "unresolved" : "resolved";
      why = u.endsWith;
    }
    let score = kind === "hook" ? B.hook : kind === "unresolved" ? B.unitUnresolved : kind === "resolved" ? B.unitResolved : B.plain;
    if (kind === "hook" && guideStrength.has(j)) score += guideStrength.get(j)! * (settings.guideCliffhangerBonus ?? 0);
    if (out.clean && inn.clean) score += B.onCameraCut;
    else score -= B.offCameraCutPenalty;
    if (loudEnding(out.t)) score += B.loudEnding;
    if (opensOnStoryPoint(inn.t)) score += B.nextOpensOnStoryPoint;
    const nu = map.units[unitOf[j]];
    if (sIndex.get(nu.first) === j && nu.opener === "weak") score -= B.weakOpenerPenalty;
    const flags: string[] = [];
    if (!out.clean) flags.push("out on a pause, no camera cut");
    if (!inn.clean) flags.push("in on a pause, no camera cut");
    return { kind, why, score, flags };
  };

  // The producer's longest part (plus the runbook's 10 s) is a hard limit, not a preference
  const hardMax = input.longestScene && input.longestScene > 0 ? input.longestScene + 10 : Infinity;
  const nodes: Node[] = [];
  const runStart: number[] = [];
  const runEnd: number[] = [];
  for (let r = 0; r < runs.length; r++) {
    const [a, b] = runs[r];
    const prevEnd = a > 0 ? S[a - 1].end : 0;
    const lo = r === 0 ? (a > 0 ? (S[a - 1].end + S[a].start) / 2 : 0) : prevEnd;
    const sIn = inPoint(a, Math.max(0, lo));
    runStart.push(nodes.length);
    nodes.push({ run: r, after: -1, next: a, out: sIn.t, inn: sIn.t, score: 0, kind: "plain", why: null, flags: sIn.clean ? [] : ["in on a pause, no camera cut"], leadInReason: sIn.reason });
    for (let i = a; i < b; i++) {
      const gap = S[i + 1].start - S[i].end;
      // A known cliffhanger line may come hard on the heels of the one before it (arguments run fast);
      // any real gap between two complete sentences is enough to break there
      const knownHook = guideStrength.has(i + 1) || cutBefore.has(i + 1);
      // A known cliffhanger line may come hard on the heels of the one before it, but only where the
      // picture cuts there too: otherwise the next part opens on the tail of someone else's shot
      const cutInGap = cutIn(S[i].end - 0.3, S[i + 1].start + 0.4) !== null;
      // Under a hard limit, any gap between two complete sentences may carry a break (a last resort
      // so a long unbroken stretch can still be split)
      const tight = gap < settings.minBreakGapSec;
      if (gap < (knownHook && cutInGap && S[i].complete ? 0.04 : settings.minBreakGapSec) && !(Number.isFinite(hardMax) && S[i].complete && gap >= 0.04)) continue;
      if (!S[i].complete && gap < 1) continue; // never between two halves of one thought
      const out = outPoint(i, S[i + 1].start);
      const inn = inPoint(i + 1, out.t);
      const sc = scoreBreak(i, i + 1, out, inn);
      if (tight && !knownHook) {
        sc.score -= 4;
        sc.flags = [...sc.flags, "tight break: no pause between the lines"];
      }
      nodes.push({ run: r, after: i, next: i + 1, out: out.t, inn: Math.max(out.t, inn.t), ...sc, leadInReason: inn.reason });
    }
    const hi = b + 1 < S.length ? S[b + 1].start : duration;
    const isLast = r === runs.length - 1;
    const out = isLast ? { t: Math.min(duration, Math.max(S[b].end + settings.handleAfterLineSec, outPoint(b, hi).t)), clean: true } : outPoint(b, hi);
    const nextKept = isLast ? -1 : runs[r + 1][0];
    const sc = isLast ? { kind: "end" as BreakKind, why: null, score: 0, flags: [] as string[] } : scoreBreak(b, nextKept, out, inPoint(nextKept, S[nextKept - 1]?.end ?? 0));
    runEnd.push(nodes.length);
    nodes.push({ run: r, after: b, next: nextKept, out: out.t, inn: out.t, ...sc, leadInReason: null });
  }

  // ---- 4. Dynamic programming over the breaks ------------------------------
  const windows = sceneWindows(settings, input.longestScene);
  const K = windows.opening.length; // states 0..K: scene index, capped
  const windowFor = (k: number) => (k < K ? windows.opening[k] : windows.standard);
  const solve = (perSceneCost: number, hard = Number.isFinite(hardMax)) => {
    const n = nodes.length;
    const cost: number[][] = Array.from({ length: n }, () => new Array(K + 1).fill(Infinity));
    const back: Array<Array<[number, number] | null>> = Array.from({ length: n }, () => new Array(K + 1).fill(null));
    cost[runStart[0]][0] = 0;
    for (let r = 0; r < runs.length; r++) {
      if (r > 0) {
        // The forced break between runs: the scene index carries over
        for (let k = 0; k <= K; k++) {
          if (cost[runEnd[r - 1]][k] < cost[runStart[r]][k]) {
            cost[runStart[r]][k] = cost[runEnd[r - 1]][k];
            back[runStart[r]][k] = [runEnd[r - 1], k];
          }
        }
      }
      for (let x = runStart[r]; x < runEnd[r]; x++) {
        for (let k = 0; k <= K; k++) {
          const c0 = cost[x][k];
          if (!Number.isFinite(c0)) continue;
          const w = windowFor(k);
          const startT = nodes[x].inn;
          for (let y = x + 1; y <= runEnd[r]; y++) {
            const L = nodes[y].out - startT;
            if (L <= 0) continue;
            if (hard && L > hardMax + 0.5) break; // nodes are in time order: every later y is longer still
            const forced = y === runEnd[r];
            if (L > 2 * w.max && !forced) {
              y = runEnd[r] - 1; // too long to be a scene; only the run's end is still worth trying
              continue;
            }
            const yn = nodes[y];
            const isFinal = yn.kind === "end";
            let len: number;
            if (L >= w.min && L <= w.max) len = B.lengthCostPerSec * Math.abs(L - w.aim);
            else if (k < K && L > w.max && L <= w.max + settings.openingHookOverrunSec && yn.kind === "hook") len = B.lengthCostPerSec * Math.abs(L - w.aim) + 1;
            else len = 50 + 0.5 * (L < w.min ? w.min - L : L - w.max);
            const hook = isFinal ? 0 : yn.score * w.weight;
            const total = c0 + len + perSceneCost - hook;
            const k2 = Math.min(K, k + 1);
            if (total < cost[y][k2]) {
              cost[y][k2] = total;
              back[y][k2] = [x, k];
            }
          }
        }
      }
    }
    const endNode = runEnd[runs.length - 1];
    let bestK = 0;
    for (let k = 1; k <= K; k++) if (cost[endNode][k] < cost[endNode][bestK]) bestK = k;
    // Nothing fits under the hard limit (an unbroken stretch longer than it): plan with it as a soft limit
    if (hard && !Number.isFinite(cost[endNode][bestK])) return solve(perSceneCost, false);
    // Walk back: a list of [startNode, endNode] scenes
    const scenes: Array<[number, number, number]> = [];
    let y = endNode;
    let k = bestK;
    while (back[y][k]) {
      const [x, kx] = back[y][k]!;
      if (nodes[x].run === nodes[y].run) scenes.push([x, y, kx]);
      y = x;
      k = kx;
    }
    scenes.reverse();
    let misses = 0;
    let hooks = 0;
    scenes.forEach(([x, yy, kx], idx) => {
      const L = nodes[yy].out - nodes[x].inn;
      const w = windowFor(kx);
      if (L < w.min - 0.5 || L > w.max + (kx < K ? settings.openingHookOverrunSec : 0) + 0.5) misses++;
      if (idx < scenes.length - 1 && nodes[yy].kind === "hook") hooks++;
    });
    const breaks = Math.max(1, scenes.length - 1);
    return { scenes, misses, hookShare: hooks / breaks, hardLimit: hard };
  };

  const sweep: CutPlan["sweep"] = [];
  let best: ReturnType<typeof solve> | null = null;
  let bestCost = B.perSceneCostSweep[0];
  for (const c of B.perSceneCostSweep) {
    const res = solve(c);
    sweep.push({ perSceneCost: c, scenes: res.scenes.length, hookShare: Math.round(res.hookShare * 100) / 100, misses: res.misses });
    const better = !best
      ? true
      : guide
        ? res.hookShare > best.hookShare + 1e-9 || (Math.abs(res.hookShare - best.hookShare) <= 1e-9 && res.misses < best.misses)
        : res.misses < best.misses || (res.misses === best.misses && res.hookShare > best.hookShare + 1e-9);
    if (better) {
      best = res;
      bestCost = c;
    }
  }

  if (best && Number.isFinite(hardMax) && !best.hardLimit) {
    notes.push(`No way to keep every part under ${Math.round(hardMax - 10)} s (+10): a stretch runs longer than that with no break between complete lines. Those parts are flagged.`);
  }

  // ---- 5. Scenes: openings, titles, report --------------------------------
  const sentenceAt = (t: number, from: "after" | "before") => {
    if (from === "after") {
      const k = S.findIndex((s) => s.start >= t - 0.05);
      return k;
    }
    for (let k = S.length - 1; k >= 0; k--) if (S[k].end <= t + 0.05) return k;
    return -1;
  };
  const scenes: PlannedScene[] = best!.scenes.map(([x, y, kx]) => {
    const sx = nodes[x];
    const sy = nodes[y];
    let start = sx.inn;
    const end = sy.out;
    const flags = [...sx.flags.filter((f) => f.startsWith("in")), ...sy.flags.filter((f) => f.startsWith("out"))];
    let leadInReason = sx.leadInReason;
    // Weak opener: skip to the unit's hook when nothing needed is skipped and the scene still fits
    const firstIdx = sentenceAt(start, "after");
    if (firstIdx >= 0) {
      const u = map.units[unitOf[firstIdx]];
      const h = u.hook ? sIndex.get(u.hook)! : -1;
      if (sIndex.get(u.first) === firstIdx && u.opener === "weak" && h > firstIdx && S[h].start - S[firstIdx].start <= 15) {
        let safe = true;
        for (let i = firstIdx; i < h; i++) if (storyPointIdx.has(i)) safe = false;
        const w = windowFor(kx);
        const newIn = inPoint(h, S[h - 1].end);
        if (safe && end - newIn.t >= w.min) {
          trims.push({ start, end: newIn.t, why: `weak opening skipped to "${S[h].text.slice(0, 60)}"` });
          start = newIn.t;
          leadInReason = newIn.reason;
        }
      }
    }
    const openIdx = sentenceAt(start, "after");
    const closeIdx = sentenceAt(end, "before");
    const leadIn = openIdx >= 0 ? Math.max(0, S[openIdx].start - start) : 0;
    if (leadIn > settings.leadInMaxSec + 0.05 && !leadInReason) flags.push(`${leadIn.toFixed(1)} s before the first line`);
    const w = windowFor(kx);
    const L = end - start;
    if (L < w.min - 0.5 || L > w.max + 0.5) flags.push(`${Math.round(L)} s, outside ${Math.round(w.min)}–${Math.round(w.max)} s`);
    const unitIds = [...new Set(Array.from({ length: Math.max(0, closeIdx - openIdx + 1) }, (_, k) => map.units[unitOf[openIdx + k]]?.id).filter(Boolean))] as string[];
    return {
      start: round2(start),
      end: round2(end),
      title: "",
      quoted: false,
      opening: openIdx >= 0 ? S[openIdx].id : null,
      closing: closeIdx >= 0 ? S[closeIdx].id : null,
      endsOn: sy.kind,
      endsWhy: sy.why,
      leadIn: round2(leadIn),
      leadInReason,
      flags,
      units: unitIds,
    };
  });

  // Gaps between scenes are trims too
  for (let i = 1; i < scenes.length; i++) {
    const gap = scenes[i].start - scenes[i - 1].end;
    if (gap > 0.5) {
      const droppedUnit = dropped.find((d) => {
        const u = map.units.find((x) => x.id === d.unit)!;
        return u.outerStart >= scenes[i - 1].end - 1 && u.outerEnd <= scenes[i].start + 1;
      });
      if (!droppedUnit) trims.push({ start: scenes[i - 1].end, end: scenes[i].start, why: gap <= settings.dropDeadAirUpToSec ? "dead air between scenes" : "pause between scenes" });
    }
  }

  scenes.forEach((sc, i) => {
    if (sc.end - sc.start > hardMax + 0.5) sc.flags.push(`over the longest-part limit: ${Math.round(sc.end - sc.start)} s`);
    if (i < scenes.length - 1 && sc.endsOn !== "hook") sc.flags.push(`no cliffhanger: ends ${sc.endsOn === "unresolved" ? "with something left open, not right before an answer" : "on a resolved beat"}`);
  });

  assignTitles(scenes, map, S, sIndex, unitOf, cutBefore, storyPointIdx);
  let cliffhangersUsed = 0;
  for (const i of guideStrength.keys()) if (scenes.some((sc, k) => k > 0 && sc.opening === S[i].id)) cliffhangersUsed++;

  const keptSeconds = scenes.reduce((s, x) => s + (x.end - x.start), 0);
  const breaks = scenes.slice(0, -1);
  let firstHookSec: number | null = null;
  if (scenes.length) {
    const s0 = scenes[0];
    const h = [...hookIdx].filter((i) => S[i].start >= s0.start - 0.05 && S[i].start <= s0.end).sort((a, b) => a - b)[0];
    firstHookSec = h === undefined ? null : round2(Math.max(0, S[h].start - s0.start));
  }
  let spKept = 0;
  for (const i of storyPointIdx) if (scenes.some((s) => S[i].start >= s.start - 0.05 && S[i].end <= s.end + 0.05)) spKept++;

  return {
    level: lvl.level,
    levelName: lvl.name,
    range: [lvl.min, lvl.max],
    sourceDuration: duration,
    keptSeconds: round2(keptSeconds),
    retained: Math.round((keptSeconds / duration) * 1000) / 1000,
    scenes,
    dropped,
    trims,
    storyPoints: { kept: spKept, total: storyPointIdx.size, analyticsApplied },
    guide: guide ? { applied: true, droppedParts, keptParts, cliffhangersUsed, cliffhangers: guideStrength.size } : null,
    hookCoverage: {
      breaks: breaks.length,
      onHook: breaks.filter((s) => s.endsOn === "hook").length,
      unresolved: breaks.filter((s) => s.endsOn === "hook" || s.endsOn === "unresolved").length,
    },
    firstHookSec,
    sweep,
    perSceneCost: bestCost,
    notes,
  };
}

function assignTitles(
  scenes: PlannedScene[],
  map: StoryMap,
  S: Sentence[],
  sIndex: Map<string, number>,
  unitOf: number[],
  cutBefore: Map<number, string>,
  storyPointIdx: Set<number>,
): void {
  const used = new Set<string>();
  const usedDescriptive = new Map<string, number>();
  for (const sc of scenes) {
    const options: Array<{ text: string; score: number; i: number }> = [];
    for (const u of map.units) for (const q of u.quotes ?? []) {
      const i = sIndex.get(q.sentence);
      if (i === undefined || S[i].start < sc.start - 0.05 || S[i].end > sc.end + 0.05) continue;
      if (!isVerbatim(q.text, S[i].text)) continue;
      const words = quoteWords(q.text).length;
      // Scene names stay short and punchy: at most seven words, best at three to six
      if (words < 2 || words > 7) continue;
      let score = 0;
      if (cutBefore.has(i) || storyPointIdx.has(i)) score += 2;
      if (words >= 3 && words <= 6) score += 1;
      if (/\?$/.test(q.text.trim())) score += 0.5;
      // A title keeps ? and ! but drops a trailing full stop or comma
      options.push({ text: q.text.trim().replace(/[.,;:…]+$/, ""), score, i });
    }
    options.sort((a, b) => b.score - a.score || a.i - b.i);
    const pick = options.find((o) => !used.has(quoteWords(o.text).join(" ")));
    if (pick) {
      used.add(quoteWords(pick.text).join(" "));
      sc.title = `"${titleCase(pick.text)}"`;
      sc.quoted = true;
      continue;
    }
    // No usable line: the main unit's own title
    const counts = new Map<number, number>();
    const a = sc.opening ? sIndex.get(sc.opening)! : 0;
    const b = sc.closing ? sIndex.get(sc.closing)! : a;
    for (let i = a; i <= b; i++) counts.set(unitOf[i], (counts.get(unitOf[i]) ?? 0) + (S[i].end - S[i].start));
    const main = [...counts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? 0;
    const base = map.units[main]?.title || "Untitled scene";
    const n = (usedDescriptive.get(base) ?? 0) + 1;
    usedDescriptive.set(base, n);
    sc.title = n > 1 ? `${base} (${n})` : base;
    sc.quoted = false;
    sc.flags.push("no quotable line; descriptive title");
  }
}

function emptyPlan(lvl: { level: number; name: string; min: number; max: number }, duration: number, dropped: CutPlan["dropped"], notes: string[], analyticsApplied: boolean, sp: number, guide: CutPlan["guide"]): CutPlan {
  return {
    level: lvl.level,
    levelName: lvl.name,
    range: [lvl.min, lvl.max],
    sourceDuration: duration,
    keptSeconds: 0,
    retained: 0,
    scenes: [],
    dropped,
    trims: [],
    storyPoints: { kept: 0, total: sp, analyticsApplied },
    guide,
    hookCoverage: { breaks: 0, onHook: 0, unresolved: 0 },
    firstHookSec: null,
    sweep: [],
    perSceneCost: 0,
    notes: [...notes, "Nothing is left to cut into scenes."],
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
