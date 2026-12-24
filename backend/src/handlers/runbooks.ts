/**
 * Runbooks API: read and edit the method each job follows.
 *
 *   GET  /runbooks                         → index (seeds the global Cut runbook if missing) + default settings
 *   GET  /runbooks/{id}?version=n          → one version (default: live, else latest)
 *   POST /runbooks                         { name, job, scope, body, settings, note } → new runbook (draft v1)
 *   POST /runbooks/{id}                    { action: "version", body, settings, note?, name?, publish? }
 *                                          { action: "publish", version }   (null switches a scoped runbook off)
 *   GET  /runbooks/resolve?category=&assetId=   → what a cut on that title would follow (series included)
 *   POST /assets/{assetId}/title-runbook   → rewrite that title's runbook from its Story Map, in the background
 */
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { checkAuth } from "../utils/auth";
import { addVersion, createRunbook, getVersion, loadIndex, mergeSettings, publishVersion, resolveRunbook, validateCutSettings } from "../services/runbooks/store";
import { DEFAULT_CUT_SETTINGS } from "../services/runbooks/seed";
import { RUNBOOK_JOBS, type CutSettings, type RunbookJob, type RunbookScope } from "../services/runbooks/types";
import { ASSET_CATEGORIES } from "../utils/assetCategory";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";

const lambdaClient = new LambdaClient({});
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const BUCKET = process.env.BUCKET_NAME!;

const reply = (statusCode: number, body: unknown) => ({
  statusCode,
  headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  body: JSON.stringify(body),
});

function parseScope(v: unknown): RunbookScope | null {
  const s = v as { kind?: string; value?: string } | null;
  if (!s || typeof s !== "object") return null;
  if (s.kind === "global") return { kind: "global" };
  if (s.kind === "category" && typeof s.value === "string" && (ASSET_CATEGORIES as readonly string[]).includes(s.value)) return { kind: "category", value: s.value };
  if (s.kind === "asset" && typeof s.value === "string" && s.value.trim()) return { kind: "asset", value: s.value.trim() };
  if (s.kind === "series" && typeof s.value === "string" && s.value.trim()) return { kind: "series", value: s.value.trim() };
  return null;
}

/** Settings a runbook stores must, merged over the defaults, still be usable. */
function checkSettings(settings: unknown): { ok: true; value: Partial<CutSettings> } | { ok: false; errors: string[] } {
  if (settings === undefined || settings === null) return { ok: true, value: {} };
  if (typeof settings !== "object" || Array.isArray(settings)) return { ok: false, errors: ["settings must be an object"] };
  const errors = validateCutSettings(mergeSettings(DEFAULT_CUT_SETTINGS, settings));
  return errors.length ? { ok: false, errors } : { ok: true, value: settings as Partial<CutSettings> };
}

export const handler = async (event: APIGatewayProxyEventV2) => {
  const auth = await checkAuth(event as never);
  if (auth) return auth;
  const method = event.requestContext?.http?.method ?? "GET";
  const id = event.pathParameters?.id;
  const path = event.rawPath ?? "";

  try {
    if (method === "GET" && path.endsWith("/runbooks/resolve")) {
      const q = event.queryStringParameters ?? {};
      // An episode follows its series' runbook too
      let seriesId = q.seriesId ?? null;
      if (!seriesId && q.assetId && process.env.ASSETS_TABLE) {
        const a = (await doc.send(new GetCommand({ TableName: process.env.ASSETS_TABLE, Key: { assetId: q.assetId }, ProjectionExpression: "parentTitleId" }))).Item;
        seriesId = typeof a?.parentTitleId === "string" && a.parentTitleId ? a.parentTitleId : q.assetId;
      }
      return reply(200, await resolveRunbook(BUCKET, "cut", { category: q.category ?? null, assetId: q.assetId ?? null, seriesId }));
    }
    // Rewrite one title's runbook from its Story Map (runs in the background; the title row shows progress)
    if (method === "POST" && /\/assets\/[^/]+\/title-runbook$/.test(path)) {
      const assetId = event.pathParameters?.assetId;
      if (!assetId || !process.env.TITLE_RUNBOOK_FUNCTION_NAME) return reply(400, { error: "No title" });
      await lambdaClient.send(new InvokeCommand({ FunctionName: process.env.TITLE_RUNBOOK_FUNCTION_NAME, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ assetId, force: true })) }));
      return reply(202, { started: true });
    }
    if (method === "GET" && !id) {
      const idx = await loadIndex(BUCKET);
      return reply(200, { ...idx, defaults: { cut: DEFAULT_CUT_SETTINGS }, categories: ASSET_CATEGORIES });
    }
    if (method === "GET" && id) {
      const idx = await loadIndex(BUCKET);
      const entry = idx.runbooks.find((r) => r.id === id);
      if (!entry) return reply(404, { error: "No such runbook" });
      const asked = Number(event.queryStringParameters?.version);
      const version = Number.isFinite(asked) && asked > 0 ? asked : (entry.liveVersion ?? Math.max(...entry.versions.map((v) => v.version)));
      const v = await getVersion(BUCKET, id, version);
      if (!v) return reply(404, { error: "No such version" });
      return reply(200, { runbook: entry, version: v });
    }

    const body = JSON.parse(event.body || "{}") as Record<string, unknown>;
    if (method === "POST" && !id) {
      const job = String(body.job ?? "cut") as RunbookJob;
      if (!(RUNBOOK_JOBS as readonly string[]).includes(job)) return reply(400, { error: "Unknown job" });
      const scope = parseScope(body.scope);
      if (!scope) return reply(400, { error: "scope must be global, a kind of title, a series, or an asset id" });
      const s = checkSettings(body.settings);
      if (!s.ok) return reply(400, { error: "Settings aren't usable", details: s.errors });
      const entry = await createRunbook(BUCKET, {
        name: String(body.name ?? ""),
        job,
        scope,
        body: String(body.body ?? ""),
        settings: s.value,
        note: typeof body.note === "string" ? body.note : undefined,
      });
      return reply(201, { runbook: entry });
    }
    if (method === "POST" && id) {
      if (body.action === "publish") {
        const v = body.version === null ? null : Number(body.version);
        if (v !== null && !Number.isFinite(v)) return reply(400, { error: "version must be a number or null" });
        return reply(200, { runbook: await publishVersion(BUCKET, id, v) });
      }
      if (body.action === "version") {
        const s = checkSettings(body.settings);
        if (!s.ok) return reply(400, { error: "Settings aren't usable", details: s.errors });
        const entry = await addVersion(BUCKET, id, {
          body: String(body.body ?? ""),
          settings: s.value,
          note: typeof body.note === "string" ? body.note : undefined,
          name: typeof body.name === "string" ? body.name : undefined,
          publish: body.publish === true,
        });
        return reply(200, { runbook: entry });
      }
      return reply(400, { error: "action must be version or publish" });
    }
    return reply(405, { error: "Method not allowed" });
  } catch (e) {
    return reply(400, { error: e instanceof Error ? e.message : String(e) });
  }
};
