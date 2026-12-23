/**
 * Score the pipeline: for every cut the IQ agent delivered, how much did the
 * producer keep (free signal), and how does a written rubric score it (Claude).
 * Grouped by prompt version and Story Map use, so a pipeline change can be
 * compared with the baseline on the same titles. Read-only on projects.
 *
 *   POST /evals            { rubric?: boolean, projectIds?: string[] } → { reportId }
 *   GET  /evals            → recent reports (summaries)
 *   GET  /evals/{reportId} → one report
 *
 * Reports live at evals/reports/{reportId}.json.
 */
import type { APIGatewayProxyEventV2, Context } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, QueryCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { randomUUID } from "crypto";
import { checkAuth } from "../utils/auth";
import { fetchTranscriptFromS3 } from "../utils/transcript";
import { compareCuts, type CutComparison } from "../services/eval/compare";
import { RUBRIC_CRITERIA, RUBRIC_VERSION, scoreCut, type ReviewLine, type RubricResult } from "../services/eval/rubric";
import { listDeliveredKeys, readJson, writeJson, type DeliveredSnapshot } from "../services/eval/snapshot";
import { loadStoryMap } from "../services/story-map/store";
import type { StoryMap } from "../services/story-map/types";

const docClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const lambda = new LambdaClient({});
const s3 = new S3Client({});
const BUCKET = process.env.BUCKET_NAME!;
const PROJECTS_TABLE = process.env.PROJECTS_TABLE!;
const ASSETS_TABLE = process.env.ASSETS_TABLE!;
const THREADS_TABLE = process.env.AGENT_THREADS_TABLE!;
const EVENTS_TABLE = process.env.AGENT_EVENTS_TABLE!;
const REPORTS = "evals/reports/";
const MAX_ITEMS = 60;
const RUBRIC_CONCURRENCY = 4;

interface EvalItem {
  projectId: string;
  assetId: string;
  title: string;
  source: "snapshot" | "events";
  promptVersion: string;
  usedStoryMap: boolean;
  finishedAt: string;
  segments: number;
  comparison: CutComparison | null;
  rubric?: RubricResult;
  error?: string;
}

interface EvalReport {
  reportId: string;
  createdAt: string;
  finishedAt?: string;
  status: "running" | "done" | "failed";
  rubricVersion: string | null;
  error?: string;
  items: EvalItem[];
  groups: Array<{
    key: string;
    n: number;
    keptRate: number | null;
    timeAgreement: number | null;
    medianEdgeMove: number | null;
    rubricOverall: number | null;
    rubric: Partial<Record<string, number>>;
  }>;
}

const reply = (statusCode: number, body: unknown) => ({
  statusCode,
  headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  body: JSON.stringify(body),
});

/* ---- Collecting delivered cuts ------------------------------------------ */

async function deliveredFromSnapshots(): Promise<Map<string, DeliveredSnapshot>> {
  const latest = new Map<string, DeliveredSnapshot>();
  for (const key of await listDeliveredKeys(BUCKET)) {
    const snap = await readJson<DeliveredSnapshot>(BUCKET, key);
    const prev = latest.get(snap.projectId);
    if (!prev || prev.finishedAt < snap.finishedAt) latest.set(snap.projectId, snap);
  }
  return latest;
}

/** Older runs (before snapshots existed): rebuild from events, while they last. */
async function deliveredFromEvents(projectId: string): Promise<Omit<DeliveredSnapshot, "assetId"> | null> {
  type Seg = { startTime: number; endTime: number; title: string };
  let lastState: Seg[] | null = null;
  let delivered: Seg[] | null = null;
  let finishedAt = "";
  let promptVersion = "unknown";
  let start: Record<string, unknown> | undefined;
  do {
    const res = await docClient.send(
      new QueryCommand({
        TableName: EVENTS_TABLE,
        KeyConditionExpression: "projectId = :p",
        ExpressionAttributeValues: { ":p": projectId },
        ExclusiveStartKey: start,
      }),
    );
    for (const item of res.Items ?? []) {
      // Events are stored as a JSON string in `data`
      let body: Record<string, unknown>;
      try {
        body = typeof item.data === "string" ? (JSON.parse(item.data) as Record<string, unknown>) : (item as Record<string, unknown>);
      } catch {
        continue;
      }
      if (body.type === "run.started" && typeof body.promptVersion === "string") promptVersion = body.promptVersion;
      if (body.type === "state.updated" && Array.isArray(body.segments)) lastState = body.segments as Seg[];
      if (body.type === "run.completed" && lastState) {
        delivered = lastState;
        finishedAt = String(item.createdAt ?? body.ts ?? "");
      }
    }
    start = res.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (start);
  if (!delivered) return null;
  const segments: Seg[] = delivered;
  return {
    projectId,
    runId: "events",
    finishedAt,
    promptVersion,
    storyMapVersion: null,
    // Prompt 1.2.0 is the first that cuts from a Story Map
    usedStoryMap: /^iq-agent-(1\.(?:[2-9]|\d{2,})|[2-9])/.test(promptVersion),
    usedShots: false,
    brief: null,
    segments: segments.map((s) => ({ start: s.startTime, end: s.endTime, title: s.title })),
    summary: "",
    iterations: 0,
    cost: null,
  };
}

async function allThreadProjectIds(): Promise<string[]> {
  const ids: string[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const res = await docClient.send(
      new ScanCommand({ TableName: THREADS_TABLE, ProjectionExpression: "projectId", ExclusiveStartKey: start }),
    );
    for (const item of res.Items ?? []) if (typeof item.projectId === "string") ids.push(item.projectId);
    start = res.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (start);
  return ids;
}

/* ---- Dialogue for the reviewer ------------------------------------------ */

async function reviewLines(asset: Record<string, unknown>, map: StoryMap | null): Promise<ReviewLine[]> {
  if (map) return map.sentences.map((s) => ({ start: s.start, end: s.end, text: s.text }));
  if (typeof asset.transcriptionUrl === "string" && asset.transcriptionUrl.startsWith("s3://")) {
    const segs = await fetchTranscriptFromS3(asset.transcriptionUrl);
    return segs.map((s) => ({ start: s.startTime, end: s.endTime, text: s.text }));
  }
  return [];
}

function storyText(map: StoryMap | null): string | null {
  if (!map) return null;
  return [
    map.logline,
    ...map.units.map((u) => `${u.title} (${Math.round(u.start)}–${Math.round(u.end)}s, ${u.role}${u.spoiler ? ", spoiler" : ""}): ${u.summary}`),
  ].join("\n");
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);

export function groupItems(items: EvalItem[]): EvalReport["groups"] {
  const groups = new Map<string, EvalItem[]>();
  for (const it of items) {
    if (it.error) continue;
    const key = `${it.promptVersion}${it.usedStoryMap ? " + Story Map" : ""}`;
    groups.set(key, [...(groups.get(key) ?? []), it]);
  }
  return [...groups.entries()].map(([key, list]) => {
    // Kept-rate only means something once the producer has had a go
    const edited = list.filter((i) => i.comparison && !i.comparison.untouched);
    const reviewed = list.filter((i) => i.rubric);
    return {
      key,
      n: list.length,
      keptRate: avg(edited.map((i) => i.comparison!.keptRate)),
      timeAgreement: avg(edited.map((i) => i.comparison!.timeAgreement)),
      medianEdgeMove: avg(edited.map((i) => i.comparison!.medianEdgeMove)),
      rubricOverall: avg(reviewed.map((i) => i.rubric!.overall)),
      rubric: Object.fromEntries(RUBRIC_CRITERIA.map((c) => [c, avg(reviewed.map((i) => i.rubric!.scores[c].score)) ?? undefined])),
    };
  });
}

/* ---- The run -------------------------------------------------------------- */

async function runEval(reportId: string, opts: { rubric: boolean; projectIds?: string[] }) {
  const report: EvalReport = {
    reportId,
    createdAt: new Date().toISOString(),
    status: "running",
    rubricVersion: opts.rubric ? RUBRIC_VERSION : null,
    items: [],
    groups: [],
  };
  try {
    const snapshots = await deliveredFromSnapshots();
    const ids = opts.projectIds?.length ? opts.projectIds : [...new Set([...snapshots.keys(), ...(await allThreadProjectIds())])];
    const items = await mapLimit(ids.slice(0, MAX_ITEMS), RUBRIC_CONCURRENCY, async (projectId): Promise<EvalItem | null> => {
      const projectRes = await docClient.send(new GetCommand({ TableName: PROJECTS_TABLE, Key: { projectId } }));
      const project = projectRes.Item;
      if (!project) return null;
      const snap = snapshots.get(projectId) ?? (await deliveredFromEvents(projectId).catch(() => null));
      if (!snap) return null;
      const assetId = String(project.assetId ?? ("assetId" in snap ? snap.assetId : ""));
      const assetRes = await docClient.send(new GetCommand({ TableName: ASSETS_TABLE, Key: { assetId } }));
      const asset = assetRes.Item ?? {};
      const current = (Array.isArray(project.segments) ? project.segments : []).map((s: Record<string, unknown>) => ({
        start: Number(s.startTime),
        end: Number(s.endTime),
      }));
      const item: EvalItem = {
        projectId,
        assetId,
        title: String(project.title ?? asset.title ?? "Untitled"),
        source: snapshots.has(projectId) ? "snapshot" : "events",
        promptVersion: snap.promptVersion,
        usedStoryMap: snap.usedStoryMap,
        finishedAt: snap.finishedAt,
        segments: snap.segments.length,
        comparison: compareCuts(snap.segments, current),
      };
      if (opts.rubric && snap.segments.length) {
        try {
          const map = asset.storyMapStatus === "ready" ? await loadStoryMap(BUCKET, assetId) : null;
          item.rubric = await scoreCut({
            title: String(asset.title ?? item.title),
            brief: snap.brief ?? project.metadata ?? null,
            story: storyText(map),
            segments: snap.segments,
            lines: await reviewLines(asset, map),
          });
        } catch (err) {
          item.error = `Rubric failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
        }
      }
      return item;
    });
    report.items = items.filter((i): i is EvalItem => i !== null);
    report.groups = groupItems(report.items);
    report.status = "done";
  } catch (err) {
    report.status = "failed";
    report.error = err instanceof Error ? err.message : String(err);
  }
  report.finishedAt = new Date().toISOString();
  await writeJson(BUCKET, `${REPORTS}${reportId}.json`, report);
}

/* ---- Handler ------------------------------------------------------------------ */

export const handler = async (event: APIGatewayProxyEventV2 & { mode?: string; reportId?: string; rubric?: boolean; projectIds?: string[] }, context: Context) => {
  if (event.mode === "run" && event.reportId) {
    await runEval(event.reportId, { rubric: event.rubric !== false, projectIds: event.projectIds });
    return { reportId: event.reportId };
  }

  const auth = await checkAuth(event as never);
  if (auth) return auth;
  const method = event.requestContext?.http?.method ?? "GET";
  const reportId = event.pathParameters?.reportId;

  if (method === "POST") {
    const body = JSON.parse(event.body || "{}") as { rubric?: boolean; projectIds?: string[] };
    const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
    await writeJson(BUCKET, `${REPORTS}${id}.json`, { reportId: id, createdAt: new Date().toISOString(), status: "running", items: [], groups: [] });
    await lambda.send(
      new InvokeCommand({
        FunctionName: context.functionName,
        InvocationType: "Event",
        Payload: Buffer.from(JSON.stringify({ mode: "run", reportId: id, rubric: body.rubric !== false, projectIds: body.projectIds })),
      }),
    );
    return reply(202, { reportId: id, status: "running" });
  }
  if (reportId) {
    try {
      return reply(200, await readJson(BUCKET, `${REPORTS}${reportId}.json`));
    } catch {
      return reply(404, { error: "No such report" });
    }
  }
  const res = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: REPORTS }));
  const keys = (res.Contents ?? []).map((o) => o.Key!).sort().reverse().slice(0, 20);
  const reports = await Promise.all(
    keys.map(async (k) => {
      const r = await readJson<EvalReport>(BUCKET, k);
      return { reportId: r.reportId, createdAt: r.createdAt, status: r.status, items: r.items.length, groups: r.groups };
    }),
  );
  return reply(200, { reports });
};
