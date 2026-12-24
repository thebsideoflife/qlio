/**
 * Runbook storage in S3:
 *   runbooks/index.json              every runbook, its scope and versions
 *   runbooks/{id}/v{n}.json          one version (body + settings), never rewritten
 * The global Cut runbook is seeded from seed.ts the first time it's missing.
 */
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { randomUUID } from "crypto";
import { DEFAULT_CUT_BODY, DEFAULT_CUT_SETTINGS } from "./seed";
import type {
  CutSettings,
  ResolvedRunbook,
  RunbookEntry,
  RunbookIndex,
  RunbookJob,
  RunbookScope,
  RunbookVersion,
  TitleGuide,
} from "./types";

const s3 = new S3Client({});
const INDEX_KEY = "runbooks/index.json";
const versionKey = (id: string, v: number) => `runbooks/${id}/v${v}.json`;

async function getJson<T>(bucket: string, key: string): Promise<T | null> {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return JSON.parse(await res.Body!.transformToString()) as T;
  } catch (e) {
    const name = (e as { name?: string }).name;
    if (name === "NoSuchKey" || name === "NotFound") return null;
    throw e;
  }
}

async function putJson(bucket: string, key: string, body: unknown): Promise<void> {
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: JSON.stringify(body, null, 2), ContentType: "application/json" }));
}

/* ---- Settings: merge and validate ---------------------------------------- */

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Deep merge for plain objects; arrays and values replace. */
export function mergeSettings<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : (over as T));
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    out[k] = isObj(out[k]) && isObj(v) ? mergeSettings(out[k], v) : v;
  }
  return out as T;
}

/** Problems that would make the code misbehave; empty when the settings are usable. */
export function validateCutSettings(s: CutSettings): string[] {
  const errs: string[] = [];
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  const win = (name: string, w: { min: number; max: number; aim: number }) => {
    if (!num(w?.min) || !num(w?.max) || !num(w?.aim)) errs.push(`${name}: min, max and aim must be numbers`);
    else if (!(w.min > 0 && w.min < w.max && w.aim >= w.min && w.aim <= w.max)) errs.push(`${name}: needs 0 < min ≤ aim ≤ max`);
  };
  win("scene", s.scene);
  if (!Array.isArray(s.openingScenes)) errs.push("openingScenes must be a list");
  else s.openingScenes.forEach((w, i) => {
    win(`openingScenes[${i}]`, w);
    if (!num(w.hookWeight) || w.hookWeight <= 0) errs.push(`openingScenes[${i}].hookWeight must be > 0`);
  });
  if (!Array.isArray(s.keepLevels) || s.keepLevels.length === 0) errs.push("keepLevels must be a non-empty list");
  else s.keepLevels.forEach((l, i) => {
    if (!num(l.level) || typeof l.name !== "string") errs.push(`keepLevels[${i}] needs a level number and a name`);
    if (!(num(l.min) && num(l.max) && l.min > 0 && l.min <= l.max && l.max <= 1)) errs.push(`keepLevels[${i}]: needs 0 < min ≤ max ≤ 1`);
  });
  for (const k of ["firstHookWithinSec", "leadInMaxSec", "minBreakGapSec", "dropDeadAirUpToSec", "handleBeforeLineSec", "handleAfterLineSec", "openingHookOverrunSec"] as const) {
    if (!num(s[k]) || s[k] < 0) errs.push(`${k} must be a number ≥ 0`);
  }
  if (s.defaultLevel !== undefined && !(num(s.defaultLevel) && s.keepLevels?.some((l) => l.level === s.defaultLevel))) errs.push("defaultLevel must be one of the keep levels");
  if (s.guideCliffhangerBonus !== undefined && !(num(s.guideCliffhangerBonus) && s.guideCliffhangerBonus >= 0)) errs.push("guideCliffhangerBonus must be a number ≥ 0");
  const b = s.breakScores;
  if (!isObj(b)) errs.push("breakScores must be an object");
  else {
    for (const [k, v] of Object.entries(b)) {
      if (k === "perSceneCostSweep") {
        if (!Array.isArray(v) || !v.length || !v.every((x) => num(x) && x >= 0)) errs.push("breakScores.perSceneCostSweep must be a list of numbers ≥ 0");
      } else if (!num(v)) errs.push(`breakScores.${k} must be a number`);
    }
  }
  return errs;
}

/* ---- Index --------------------------------------------------------------- */

export async function loadIndex(bucket: string): Promise<RunbookIndex> {
  const idx = (await getJson<RunbookIndex>(bucket, INDEX_KEY)) ?? { runbooks: [] };
  if (!idx.runbooks.some((r) => r.job === "cut" && r.scope.kind === "global")) {
    const now = new Date().toISOString();
    const id = "cut-global";
    const v: RunbookVersion = {
      id,
      version: 1,
      createdAt: now,
      note: "From the Qlio EDL Runbook v1.9 and Metadata Runbook v1.2 (Step 5)",
      body: DEFAULT_CUT_BODY,
      settings: DEFAULT_CUT_SETTINGS,
    };
    await putJson(bucket, versionKey(id, 1), v);
    idx.runbooks.unshift({
      id,
      name: "Qlio Cut Runbook",
      job: "cut",
      scope: { kind: "global" },
      liveVersion: 1,
      versions: [{ version: 1, createdAt: now, note: v.note }],
      updatedAt: now,
    });
    await putJson(bucket, INDEX_KEY, idx);
  }
  return idx;
}

export async function getVersion(bucket: string, id: string, version: number): Promise<RunbookVersion | null> {
  return getJson<RunbookVersion>(bucket, versionKey(id, version));
}

function sameScope(a: RunbookScope, b: RunbookScope): boolean {
  return a.kind === b.kind && (a.kind === "global" || (b.kind !== "global" && a.value === b.value));
}

export async function createRunbook(
  bucket: string,
  input: { name: string; job: RunbookJob; scope: RunbookScope; body: string; settings: Partial<CutSettings>; note?: string; guide?: TitleGuide | null; generated?: RunbookVersion["generated"]; publish?: boolean },
): Promise<RunbookEntry> {
  const idx = await loadIndex(bucket);
  if (idx.runbooks.some((r) => r.job === input.job && sameScope(r.scope, input.scope))) {
    throw new Error("A runbook for that job and scope already exists; add a version to it instead.");
  }
  const now = new Date().toISOString();
  const id = `${input.job}-${randomUUID().slice(0, 8)}`;
  const note = input.note?.trim() || "First version";
  await putJson(bucket, versionKey(id, 1), { id, version: 1, createdAt: now, note, body: input.body, settings: input.settings, guide: input.guide ?? null, generated: input.generated ?? null } satisfies RunbookVersion);
  const entry: RunbookEntry = { id, name: input.name.trim() || "Untitled runbook", job: input.job, scope: input.scope, liveVersion: input.publish ? 1 : null, versions: [{ version: 1, createdAt: now, note }], updatedAt: now };
  idx.runbooks.push(entry);
  await putJson(bucket, INDEX_KEY, idx);
  return entry;
}

/** Saves a new version (a draft until published). */
export async function addVersion(
  bucket: string,
  id: string,
  input: { body: string; settings: Partial<CutSettings>; note?: string; name?: string; publish?: boolean; guide?: TitleGuide | null; generated?: RunbookVersion["generated"] },
): Promise<RunbookEntry> {
  const idx = await loadIndex(bucket);
  const entry = idx.runbooks.find((r) => r.id === id);
  if (!entry) throw new Error("No such runbook");
  // A person's edit keeps the title guide unless they replace it
  if (input.guide === undefined && entry.liveVersion != null) {
    const live = await getVersion(bucket, id, entry.liveVersion);
    if (live?.guide) input = { ...input, guide: live.guide };
  }
  const version = Math.max(0, ...entry.versions.map((v) => v.version)) + 1;
  const now = new Date().toISOString();
  const note = input.note?.trim() || `Version ${version}`;
  await putJson(bucket, versionKey(id, version), { id, version, createdAt: now, note, body: input.body, settings: input.settings, guide: input.guide ?? null, generated: input.generated ?? null } satisfies RunbookVersion);
  entry.versions.push({ version, createdAt: now, note });
  if (input.name?.trim()) entry.name = input.name.trim();
  if (input.publish) entry.liveVersion = version;
  entry.updatedAt = now;
  await putJson(bucket, INDEX_KEY, idx);
  return entry;
}

/** The runbook for one job and scope, if there is one. */
export async function findRunbook(bucket: string, job: RunbookJob, scope: RunbookScope): Promise<RunbookEntry | null> {
  const idx = await loadIndex(bucket);
  return idx.runbooks.find((r) => r.job === job && sameScope(r.scope, scope)) ?? null;
}

/** Makes a version live (also how a rollback is done). */
export async function publishVersion(bucket: string, id: string, version: number | null): Promise<RunbookEntry> {
  const idx = await loadIndex(bucket);
  const entry = idx.runbooks.find((r) => r.id === id);
  if (!entry) throw new Error("No such runbook");
  if (version !== null && !entry.versions.some((v) => v.version === version)) throw new Error("No such version");
  if (version === null && entry.scope.kind === "global") throw new Error("The global runbook can't be switched off; publish another version instead.");
  entry.liveVersion = version;
  entry.updatedAt = new Date().toISOString();
  await putJson(bucket, INDEX_KEY, idx);
  return entry;
}

/* ---- Resolve: what a run uses -------------------------------------------- */

const SCOPE_ORDER: Record<RunbookScope["kind"], number> = { global: 0, category: 1, series: 2, asset: 3 };

/**
 * The runbook a run follows: every live runbook for the job that applies to
 * this title, general first, specific last. Settings merge field by field;
 * bodies are read in that order. `draft` lets one runbook be tried at a
 * given version before it goes live.
 */
export async function resolveRunbook(
  bucket: string,
  job: RunbookJob,
  target: { category?: string | null; assetId?: string | null; seriesId?: string | null },
  draft?: { id: string; version: number } | null,
): Promise<ResolvedRunbook> {
  const idx = await loadIndex(bucket);
  const applies = idx.runbooks
    .filter((r) => r.job === job)
    .filter(
      (r) =>
        r.scope.kind === "global" ||
        (r.scope.kind === "category" && !!target.category && r.scope.value === target.category) ||
        (r.scope.kind === "series" && !!target.seriesId && r.scope.value === target.seriesId) ||
        (r.scope.kind === "asset" && !!target.assetId && r.scope.value === target.assetId),
    )
    .sort((a, b) => SCOPE_ORDER[a.scope.kind] - SCOPE_ORDER[b.scope.kind]);

  let settings: CutSettings = DEFAULT_CUT_SETTINGS;
  const bodies: string[] = [];
  const stamp: ResolvedRunbook["stamp"] = [];
  let guide: ResolvedRunbook["guide"] = null;
  for (const r of applies) {
    const version = draft?.id === r.id ? draft.version : r.liveVersion;
    if (version == null) continue;
    const v = await getVersion(bucket, r.id, version);
    if (!v) continue;
    const merged = mergeSettings(settings, v.settings);
    if (validateCutSettings(merged).length) continue; // a broken override is skipped, never half-applied
    settings = merged;
    if (v.guide) guide = v.guide;
    if (v.body.trim()) bodies.push(applies.length > 1 && r.scope.kind !== "global" ? `${v.body.trim()}\n\n(This runbook applies to ${r.scope.kind === "category" ? `${r.scope.value} titles` : r.scope.kind === "series" ? "every episode of this series" : "this title"} and overrides the more general ones where they differ.)` : v.body.trim());
    stamp.push({ id: r.id, name: r.name, version, scope: r.scope });
  }
  return { job, settings, body: bodies.join("\n\n---\n\n"), stamp, guide };
}
