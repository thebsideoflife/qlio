/**
 * The runbook's checks, run on any cut (the planner's, or the agent's after
 * edits). Blocking items stop a finish until fixed or explained with a
 * recorded decision; warnings are reported to the agent and the producer.
 */
import type { CutSettings, TitleGuide } from "../runbooks/types";
import { isVerbatim, quotedText, quoteWords } from "../story-map/quotes";
import type { StoryMap } from "../story-map/types";
import { sceneWindows } from "./plan";

export type DecisionKind = "drop_story_point" | "keep_level" | "lead_in" | "opening_exception" | "title";

export interface CutDecision {
  kind: DecisionKind;
  /** Sentence id (story points) or segment id (lead-ins, openings, titles). */
  ref: string | null;
  reason: string;
  at: string;
}

export interface CheckSegment {
  id: string;
  startTime: number;
  endTime: number;
  title: string;
}

export interface CutCheck {
  blocking: string[];
  warnings: string[];
  retained: number;
  hookCoverage: { breaks: number; onHook: number; unresolved: number };
  firstHookSec: number | null;
  storyPoints: { kept: number; total: number };
  summary: string;
}

const fmt = (t: number) => {
  const s = Math.max(0, Math.round(t));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};

export function checkCut(
  segmentsIn: CheckSegment[],
  map: StoryMap,
  settings: CutSettings,
  opts: { level: number; longestScene?: number | null; decisions: CutDecision[]; guide?: TitleGuide | null },
): CutCheck {
  const segs = [...segmentsIn].sort((a, b) => a.startTime - b.startTime);
  const S = map.sentences;
  const blocking: string[] = [];
  const warnings: string[] = [];
  const has = (kind: DecisionKind, ref: string | null) => opts.decisions.some((d) => d.kind === kind && (ref === null || d.ref === ref));
  const label = (i: number) => `Scene ${i + 1} "${segs[i].title || "untitled"}"`;
  const sIndex = new Map(S.map((s) => [s.id, s.index]));
  const unitOf: number[] = new Array(S.length).fill(0);
  map.units.forEach((u, ui) => {
    for (let i = sIndex.get(u.first)!; i <= sIndex.get(u.last)!; i++) unitOf[i] = ui;
  });
  const cutBefore = new Set<number>();
  for (const u of map.units) for (const c of u.cutBefore ?? []) {
    const i = sIndex.get(c.sentence);
    if (i !== undefined) cutBefore.add(i);
  }

  // Never cut through a line
  for (const [i, seg] of segs.entries()) {
    for (const edge of [seg.startTime, seg.endTime] as const) {
      const hit = S.find((s) => s.start + 0.08 < edge && edge < s.end - 0.08);
      if (hit) blocking.push(`${label(i)} ${edge === seg.startTime ? "starts" : "ends"} at ${fmt(edge)}, inside the line ${hit.id} "${hit.text.slice(0, 50)}". Move the edge to a pause.`);
    }
  }

  // Windows, openings, lead-ins
  const windows = sceneWindows(settings, opts.longestScene);
  segs.forEach((seg, i) => {
    const w = i < windows.opening.length ? windows.opening[i] : windows.standard;
    const L = seg.endTime - seg.startTime;
    const overrun = i < windows.opening.length ? settings.openingHookOverrunSec : 0;
    // The producer's longest part is a hard limit: no recorded decision excuses it
    if (opts.longestScene && opts.longestScene > 0 && L > opts.longestScene + 10 + 0.5) {
      blocking.push(`${label(i)} runs ${fmt(L)}, past the producer's longest part (${fmt(opts.longestScene)}, up to ${fmt(opts.longestScene + 10)}). Split it so each part ends right before an answer.`);
    } else if ((L < w.min - 0.5 || L > w.max + overrun + 0.5) && !has("opening_exception", seg.id)) {
      warnings.push(`${label(i)} runs ${fmt(L)}, outside its ${fmt(w.min)}–${fmt(w.max)} window${i < windows.opening.length ? " (an opening scene)" : ""}.`);
    }
    const first = S.find((s) => s.start >= seg.startTime - 0.08);
    if (first && first.start < seg.endTime) {
      const leadIn = first.start - seg.startTime;
      if (leadIn > settings.leadInMaxSec + 0.1 && !has("lead_in", seg.id)) {
        warnings.push(`${label(i)} runs ${leadIn.toFixed(1)} s before its first line. Start closer to it, or record why the lead-in earns its place.`);
      }
    }
  });

  // The title guide: its cliffhanger lines are hooks; story points in the parts it drops may go
  const guide = opts.guide ?? null;
  for (const c of guide?.cliffhangers ?? []) {
    const i = sIndex.get(c.sentence);
    if (i !== undefined) cutBefore.add(i);
  }
  const unitIdx = new Map(map.units.map((u, i) => [u.id, i]));
  const inDroppedPart = new Set<number>();
  for (const p of guide?.parts ?? []) {
    if (p.keep) continue;
    const a = unitIdx.get(p.firstUnit);
    const b = unitIdx.get(p.lastUnit);
    if (a !== undefined && b !== undefined) for (let i = a; i <= b; i++) inDroppedPart.add(i);
  }

  // Breaks: Scenes 1–3 end unresolved (with a title guide, every scene); coverage for the rest
  let onHook = 0;
  let unresolved = 0;
  for (let i = 0; i < segs.length - 1; i++) {
    const nextIdx = S.findIndex((s) => s.start >= segs[i].endTime - 0.08);
    const lastIdx = nextIdx > 0 ? nextIdx - 1 : -1;
    let ends: "hook" | "unresolved" | "other" = "other";
    if (nextIdx >= 0 && cutBefore.has(nextIdx)) ends = "hook";
    else if (lastIdx >= 0 && nextIdx >= 0 && unitOf[lastIdx] !== unitOf[nextIdx] && map.units[unitOf[lastIdx]].endsOn === "unresolved") ends = "unresolved";
    if (ends === "hook") onHook++;
    if (ends !== "other") unresolved++;
    if (guide && ends !== "hook" && !has("opening_exception", segs[i].id)) {
      warnings.push(`${label(i)} doesn't end right before an answer. The title runbook wants every part to end on a cliffhanger: move its end to just before one, or record why none exists there.`);
    } else if (i < windows.opening.length && ends === "other" && !has("opening_exception", segs[i].id)) {
      warnings.push(`${label(i)} is an opening scene but doesn't end on unresolved tension. End it right before an answer, or record why no cliffhanger exists there.`);
    }
  }

  // Scene 1's first hook
  let firstHookSec: number | null = null;
  if (segs.length) {
    const s0 = segs[0];
    const hookish = new Set<number>(cutBefore);
    for (const u of map.units) {
      if (u.hook) hookish.add(sIndex.get(u.hook)!);
      if (u.opener === "strong") hookish.add(sIndex.get(u.first)!);
    }
    for (const m of map.moments) if (m.storyPoint || m.kind === "hook" || m.kind === "reveal" || m.kind === "cliffhanger") hookish.add(sIndex.get(m.sentence)!);
    const h = [...hookish].filter((i) => S[i] && S[i].start >= s0.startTime - 0.08 && S[i].start <= s0.endTime).sort((a, b) => a - b)[0];
    firstHookSec = h === undefined ? null : Math.max(0, S[h].start - s0.startTime);
    if ((firstHookSec === null || firstHookSec > settings.firstHookWithinSec) && !has("opening_exception", s0.id)) {
      warnings.push(`Scene 1's first hook lands ${firstHookSec === null ? "nowhere in it" : `${firstHookSec.toFixed(0)} s in`}; the runbook wants it within ${settings.firstHookWithinSec} s.`);
    }
  }

  // Story points: kept, or dropped with a reason
  let spKept = 0;
  const points = map.moments.filter((m) => m.storyPoint);
  for (const m of points) {
    const s = S[sIndex.get(m.sentence)!];
    const inCut = segs.some((g) => s.start >= g.startTime - 0.08 && s.end <= g.endTime + 0.08);
    if (inCut) spKept++;
    else if (inDroppedPart.has(unitOf[sIndex.get(m.sentence)!])) continue; // went with a part the title runbook drops
    else if (!has("drop_story_point", m.sentence)) {
      blocking.push(`Story point ${m.sentence} at ${fmt(s.start)} ("${m.why}") is not in the cut. Keep it, or record_decision drop_story_point with the reason nothing later depends on it.`);
    }
  }

  // Titles: a quoted title is verbatim from its scene, and no quote is used twice
  const seen = new Map<string, number>();
  segs.forEach((g, i) => {
    const q = quotedText(g.title);
    if (!q) return;
    const ok = S.some((s) => s.start >= g.startTime - 0.08 && s.end <= g.endTime + 0.08 && isVerbatim(q, s.text));
    if (!ok && !has("title", g.id)) blocking.push(`${label(i)} is in quotes but those words aren't spoken in the scene. Use a verbatim line from it, or drop the quotation marks.`);
    const key = quoteWords(q).join(" ");
    if (seen.has(key)) blocking.push(`${label(i)} reuses the quote from Scene ${seen.get(key)! + 1}. Every quote is used once.`);
    else seen.set(key, i);
  });

  // Keep level
  const lvl = settings.keepLevels.find((l) => l.level === opts.level) ?? settings.keepLevels[0];
  const kept = segs.reduce((s, g) => s + Math.max(0, g.endTime - g.startTime), 0);
  const retained = map.duration > 0 ? kept / map.duration : 0;
  // A title runbook may come in short (it drops whole parts); only running long blocks
  const tooShort = retained < lvl.min - 0.03 && !guide;
  if (guide && retained < lvl.min - 0.03 && segs.length) warnings.push(`The cut keeps ${Math.round(retained * 100)}%, under ${lvl.name}'s ${Math.round(lvl.min * 100)}%, because the title runbook drops whole parts. That's fine if every part still ends on a cliffhanger.`);
  if ((tooShort || retained > lvl.max + 0.03) && segs.length && !has("keep_level", null)) {
    blocking.push(`The cut keeps ${Math.round(retained * 100)}% of the title; ${lvl.name} keeps ${Math.round(lvl.min * 100)}–${Math.round(lvl.max * 100)}%. Adjust it, or record_decision keep_level explaining the difference.`);
  }

  const breaks = Math.max(0, segs.length - 1);
  const summary =
    `Runbook checks: ${segs.length} scenes, ${Math.round(retained * 100)}% kept (${lvl.name}: ${Math.round(lvl.min * 100)}–${Math.round(lvl.max * 100)}%); ` +
    `${onHook}/${breaks} breaks right before an answer, ${unresolved}/${breaks} on unresolved tension; ` +
    `story points ${spKept}/${points.length}; Scene 1 first hook ${firstHookSec === null ? "none" : `${firstHookSec.toFixed(0)} s`}.`;

  return { blocking, warnings, retained, hookCoverage: { breaks, onHook, unresolved }, firstHookSec, storyPoints: { kept: spKept, total: points.length }, summary };
}
