/**
 * Producer corrections to a Story Map: merge a unit with the next one, split
 * one at a sentence, rename or re-describe one. Every edit goes back through
 * normalizeStoryMap, so units stay in order, cover the script and get their
 * times from the words; units are renumbered after a merge or split.
 */
import { normalizeStoryMap } from "./build";
import type { StoryMap, StoryUnit } from "./types";

export type StoryMapEdit =
  | { action: "merge"; unit: string }
  | { action: "split"; unit: string; at: string }
  | { action: "edit"; unit: string; title?: string; summary?: string };

function rawUnit(u: StoryUnit): Record<string, unknown> {
  const { id: _id, start: _s, end: _e, outerStart: _os, outerEnd: _oe, edgeIn: _ei, edgeOut: _eo, repaired: _r, ...rest } = u;
  return rest;
}

export function applyStoryMapEdit(map: StoryMap, edit: StoryMapEdit): StoryMap | { error: string } {
  const i = map.units.findIndex((u) => u.id === String(edit.unit ?? "").toUpperCase());
  if (i < 0) return { error: `No unit ${edit.unit}` };
  const units = map.units.map(rawUnit);
  const u = map.units[i];

  if (edit.action === "merge") {
    const next = map.units[i + 1];
    if (!next) return { error: `${u.id} is the last unit; there is nothing after it to merge` };
    units.splice(i, 2, {
      ...units[i],
      last: next.last,
      summary: [u.summary, next.summary].filter(Boolean).join(" "),
      who: [...new Set([...u.who, ...next.who])],
      standalone: Math.max(u.standalone, next.standalone),
      strength: Math.max(u.strength, next.strength),
      hook: u.hook ?? next.hook,
      payoff: next.payoff ?? u.payoff,
      spoiler: u.spoiler || next.spoiler,
      needsVisual: u.needsVisual || next.needsVisual,
      notes: [u.notes, next.notes].filter(Boolean).join(" ") || null,
      contribution: bestContribution(u.contribution, next.contribution),
      endsOn: next.endsOn,
      endsWith: next.endsWith,
      // The old seam is no longer a unit edge, but a cliffhanger there is still a place to end a scene
      cutBefore: [...(u.cutBefore ?? []), ...(u.endsOn === "unresolved" ? [{ sentence: next.first, why: u.endsWith ?? "left unresolved" }] : []), ...(next.cutBefore ?? [])],
      quotes: [...(u.quotes ?? []), ...(next.quotes ?? [])],
    });
  } else if (edit.action === "split") {
    const at = map.sentences.find((s) => s.id === String(edit.at ?? "").toUpperCase());
    const first = map.sentences.find((s) => s.id === u.first)!;
    const last = map.sentences.find((s) => s.id === u.last)!;
    if (!at || at.index <= first.index || at.index > last.index) {
      return { error: `Split ${u.id} at a sentence after ${u.first}, up to ${u.last}` };
    }
    const before = map.sentences[at.index - 1].id;
    const inFirst = (id: string | null) => (id && map.sentences.find((s) => s.id === id)!.index < at.index ? id : null);
    const inSecond = (id: string | null) => (id && map.sentences.find((s) => s.id === id)!.index >= at.index ? id : null);
    units.splice(
      i,
      1,
      // cutBefore and quotes are filtered to each half by normalizeStoryMap
      { ...units[i], last: before, hook: inFirst(u.hook), payoff: inFirst(u.payoff), endsOn: null, endsWith: null },
      { ...units[i], first: at.id, title: `${u.title} (cont.)`, hook: inSecond(u.hook), payoff: inSecond(u.payoff), opener: null },
    );
  } else if (edit.action === "edit") {
    if (typeof edit.title === "string" && edit.title.trim()) units[i].title = edit.title.trim().slice(0, 80);
    if (typeof edit.summary === "string") units[i].summary = edit.summary.trim().slice(0, 600);
  } else {
    return { error: "Unknown edit" };
  }

  // Acts and chapters go back in as "starts at this sentence", then re-snap to the new units
  const backToRaw = (spans: StoryMap["acts"], key: "label" | "title") =>
    spans.map((sp) => ({ [key]: sp.title, summary: sp.summary, first: map.units.find((x) => x.id === sp.firstUnit)?.first }));
  const next = normalizeStoryMap(
    { ...map, units, acts: backToRaw(map.acts ?? [], "label"), chapters: backToRaw(map.chapters ?? [], "title") },
    { assetId: map.assetId, title: "", duration: map.duration, words: [] },
    map.sentences,
    map.model,
  );
  return { ...next, createdAt: map.createdAt, repairs: map.repairs, editedAt: new Date().toISOString() };
}

const CONTRIBUTION_RANK = ["core", "supporting", "connective", "detour", "plumbing"];
function bestContribution<T extends string | null>(a: T, b: T): T {
  if (!a) return b;
  if (!b) return a;
  return CONTRIBUTION_RANK.indexOf(a) <= CONTRIBUTION_RANK.indexOf(b) ? a : b;
}
