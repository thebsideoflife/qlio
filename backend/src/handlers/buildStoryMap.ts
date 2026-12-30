/**
 * Build the Story Map for one title: read the whole script once with Claude
 * and store the story units every cut works from. Started after transcription
 * (and on demand from the app). Event: { assetId, force? }.
 */
import { Handler } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { LEGACY_TRANSCRIPTION_VERSION, originalTranscriptKey, parseTranscriptJson } from "../utils/transcript-format";
import { buildStoryMap, StoryMapError } from "../services/story-map/build";
import { saveStoryMap, storyMapKey } from "../services/story-map/store";
import { askForFixes, nameCandidates, nameTokens, NAME_FIXES_VERSION, validFixes, writeNameFixes, type NameFix } from "../services/cast/nameFixes";
import { STORY_MAP_VERSION } from "../services/story-map/types";
import { SHOTS_VERSION } from "../services/shots/detect";
import type { Word } from "../services/story-map/sentences";

const docClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3 = new S3Client({});
const lambdaClient = new LambdaClient({});
const TABLE_NAME = process.env.TABLE_NAME!;
const BUCKET = process.env.BUCKET_NAME!;
/** A build that has been "building" this long died (timeout) and may be restarted. */
const STALE_BUILD_MS = 20 * 60 * 1000;

async function setStatus(assetId: string, fields: Record<string, unknown>, remove: string[] = []) {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = { ":u": new Date().toISOString() };
  const sets = ["storyMapUpdatedAt = :u"];
  Object.entries(fields).forEach(([k, v], i) => {
    names[`#f${i}`] = k;
    values[`:v${i}`] = v;
    sets.push(`#f${i} = :v${i}`);
  });
  await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { assetId },
      UpdateExpression: `SET ${sets.join(", ")}${remove.length ? ` REMOVE ${remove.join(", ")}` : ""}`,
      ConditionExpression: "attribute_exists(assetId)",
      ...(Object.keys(names).length ? { ExpressionAttributeNames: names } : {}),
      ExpressionAttributeValues: values,
    }),
  );
}

async function loadWords(transcriptionUrl: string): Promise<Word[]> {
  const [, , bucket, ...rest] = transcriptionUrl.split("/");
  const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: rest.join("/") }));
  const parsed = parseTranscriptJson(JSON.parse(await res.Body!.transformToString()));
  if (parsed.kind === "original") return parsed.words;
  return parsed.lines.flatMap((l) => l.words);
}

type NameFixEvent = { names?: string[]; undo?: string; add?: { from: string; to: string } };
type Spelling = { from: string; to: string };

/** The series a title belongs to (its parent), or the title itself. */
async function seriesOf(asset: Record<string, unknown>): Promise<Record<string, unknown>> {
  const parentId = typeof asset.parentTitleId === "string" ? asset.parentTitleId : null;
  if (!parentId) return asset;
  const res = await docClient.send(new GetCommand({ TableName: TABLE_NAME, Key: { assetId: parentId } }));
  return res.Item ?? asset;
}

/** Find and write misheard cast names, add a producer's spelling, or undo one. */
async function runNameFixes(assetId: string, asset: Record<string, unknown>, job: NameFixEvent) {
  // The transcription's own file (the current version's original): fixes always start from it
  const stored = asset.transcriptionUrl as string;
  const version = typeof asset.transcriptionVersion === "string" ? asset.transcriptionVersion : "";
  const [, , tBucket] = stored.split("/");
  const url = version && version !== LEGACY_TRANSCRIPTION_VERSION ? `s3://${tBucket}/${originalTranscriptKey(assetId, version)}` : stored;
  const current = (Array.isArray(asset.nameFixes) ? asset.nameFixes : []) as NameFix[];
  const rejected = new Set((Array.isArray(asset.nameFixesRejected) ? asset.nameFixesRejected : []) as string[]);
  const series = await seriesOf(asset);
  let spellings = (Array.isArray(series.seriesNameFixes) ? series.seriesNameFixes : []) as Spelling[];
  if (job.add) {
    // A producer's spelling holds for the whole series (every episode picks it up)
    const from = job.add.from.trim();
    const to = job.add.to.trim();
    spellings = [...spellings.filter((x) => x.from !== from), { from, to }];
    rejected.delete(from);
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: { assetId: series.assetId as string },
        UpdateExpression: "SET seriesNameFixes = :f, seriesNameFixesAt = :u",
        ExpressionAttributeValues: { ":f": spellings, ":u": new Date().toISOString() },
      }),
    );
  }
  if (job.undo) {
    rejected.add(job.undo);
    if (spellings.some((x) => x.from === job.undo)) {
      spellings = spellings.filter((x) => x.from !== job.undo);
      await docClient.send(
        new UpdateCommand({
          TableName: TABLE_NAME,
          Key: { assetId: series.assetId as string },
          UpdateExpression: "SET seriesNameFixes = :f, seriesNameFixesAt = :u",
          ExpressionAttributeValues: { ":f": spellings, ":u": new Date().toISOString() },
        }),
      );
    }
  }
  const [, , bucket, ...rest] = url.split("/");
  const legacyUrl = `s3://${bucket}/${rest.join("/").replace(/\.json$/, "")}.original.json`;
  // Always read the untouched words, so a second run sees what the first did
  const words = await loadWords(legacyUrl).catch(() => loadWords(url));
  const countOf = (from: string) => words.filter((w) => w.value.replace(/^[^\p{L}]+/u, "").replace(/(['’]s)?[^\p{L}]*$/u, "") === from).length;
  let fixes: NameFix[];
  if (job.undo || job.add) {
    fixes = current.filter((f) => !rejected.has(f.from) && !spellings.some((x) => x.from === f.from));
  } else {
    const names = [...new Set([...(job.names ?? []), ...spellings.map((x) => x.to)].filter(Boolean))];
    const tokens = nameTokens(names);
    const candidates = nameCandidates(words, tokens).filter((c) => !rejected.has(c.word) && !spellings.some((x) => x.from === c.word));
    const answers = await askForFixes({ title: String(asset.title || asset.originalName || ""), names, candidates });
    fixes = validFixes(answers, candidates, tokens);
    console.log(`[NameFixes] ${assetId}: ${candidates.length} candidates, fixes ${JSON.stringify(fixes)}`);
  }
  // The producer's own spellings always apply
  for (const sp of spellings) {
    if (rejected.has(sp.from)) continue;
    const count = countOf(sp.from);
    if (count) fixes.push({ from: sp.from, to: sp.to, count });
  }
  const fixedUrl = await writeNameFixes({
    baseUrl: url,
    storyMap: asset.storyMapStatus === "ready" ? { bucket: BUCKET, key: storyMapKey(assetId) } : undefined,
    fixes,
  });
  await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { assetId },
      UpdateExpression:
        "SET nameFixes = :f, nameFixesRejected = :r, nameFixesAt = :u, nameFixesVersion = :v, nameFixedUrl = :t" +
        // An earlier build pointed transcriptionUrl at a fixed copy; it belongs on the transcription's own file
        (stored.includes("/names-") ? ", transcriptionUrl = :base" : ""),
      // Only if no new transcription landed meanwhile
      ConditionExpression: "attribute_not_exists(transcriptionVersion) OR transcriptionVersion = :tv",
      ExpressionAttributeValues: {
        ":f": fixes,
        ":r": [...rejected],
        ":u": new Date().toISOString(),
        ":v": NAME_FIXES_VERSION,
        ":t": fixedUrl === url ? null : fixedUrl,
        ...(stored.includes("/names-") ? { ":base": url } : {}),
        ":tv": asset.transcriptionVersion ?? null,
      },
    }),
  );
  return { assetId, nameFixes: fixes };
}

export const handler: Handler<{ assetId: string; force?: boolean; nameFixes?: NameFixEvent }> = async (event) => {
  const { assetId } = event;
  const res = await docClient.send(new GetCommand({ TableName: TABLE_NAME, Key: { assetId } }));
  const asset = res.Item;
  if (!asset) return { assetId, skipped: "no such title" };
  if (event.nameFixes) {
    if (typeof asset.transcriptionUrl !== "string" || !asset.transcriptionUrl.startsWith("s3://")) return { assetId, skipped: "no transcript" };
    try {
      return await runNameFixes(assetId, asset, event.nameFixes);
    } catch (err) {
      console.error(`[NameFixes] ${assetId} failed:`, err);
      return { assetId, error: String(err) };
    }
  }
  if (typeof asset.transcriptionUrl !== "string" || !asset.transcriptionUrl.startsWith("s3://")) {
    await setStatus(assetId, { storyMapStatus: "failed", storyMapError: "This title has no transcript yet" });
    return { assetId, skipped: "no transcript" };
  }
  const building =
    asset.storyMapStatus === "building" &&
    Date.now() - Date.parse(String(asset.storyMapUpdatedAt ?? "")) < STALE_BUILD_MS;
  if (!event.force && (building || (asset.storyMapStatus === "ready" && Number(asset.storyMapVersion) >= STORY_MAP_VERSION))) {
    return { assetId, skipped: building ? "already building" : "already built" };
  }

  await setStatus(assetId, { storyMapStatus: "building" }, ["storyMapError"]);
  // Camera cuts sharpen the map's edges; find them alongside (skipped if done)
  if (
    process.env.SHOTS_FUNCTION_NAME &&
    asset.shotsStatus !== "building" &&
    (asset.shotsStatus !== "ready" || Number(asset.shotsVersion) < SHOTS_VERSION)
  ) {
    await lambdaClient
      .send(new InvokeCommand({ FunctionName: process.env.SHOTS_FUNCTION_NAME, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ assetId })) }))
      .catch((err) => console.warn(`[StoryMap] could not start cut detection for ${assetId}:`, err));
  }
  try {
    const words = await loadWords(asset.transcriptionUrl);
    const lastWordEnd = words.reduce((m, w) => Math.max(m, w.end), 0);
    const map = await buildStoryMap({
      assetId,
      title: String(asset.title || asset.originalName || "Untitled"),
      duration: Number(asset.duration) > 0 ? Number(asset.duration) : lastWordEnd,
      category: typeof asset.category === "string" ? asset.category : null,
      showInfo: asset.showInfo ?? null,
      words,
    });
    await saveStoryMap(BUCKET, map);
    await setStatus(assetId, {
      storyMapStatus: "ready",
      storyMapVersion: map.version,
      storyMapUnits: map.units.length,
      storyMapModel: map.model,
    });
    // The title's runbook is written from the new map
    if (process.env.TITLE_RUNBOOK_FUNCTION_NAME) {
      await lambdaClient
        .send(new InvokeCommand({ FunctionName: process.env.TITLE_RUNBOOK_FUNCTION_NAME, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ assetId })) }))
        .catch((err) => console.warn(`[StoryMap] could not start the title runbook for ${assetId}:`, err));
    }
    return { assetId, units: map.units.length, repairs: map.repairs.length };
  } catch (err) {
    console.error(`[StoryMap] ${assetId} failed:`, err);
    const message = err instanceof StoryMapError ? err.message : `The read failed: ${err instanceof Error ? err.message : String(err)}`;
    await setStatus(assetId, { storyMapStatus: "failed", storyMapError: message.slice(0, 500) });
    return { assetId, error: message };
  }
};
