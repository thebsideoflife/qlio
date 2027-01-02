import { normalizeAssetCategory } from "../utils/assetCategory";
import { APIGatewayProxyHandler } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  confidentMatch,
  dialogueSample,
  identifyTitle,
  isTmdbPosterUrl,
  kindForCategory,
  matchIdentified,
  PosterArtNotConfigured,
  POSTER_LOOKUP_VERSION,
  posterSearchQuery,
  searchPosters,
  type IdentifiedTitle,
  type PosterResult,
} from "../services/posterArt";
import { fetchTranscriptFromS3 } from "../utils/transcript";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { loadStoryMap, saveStoryMap } from "../services/story-map/store";
import { NAME_FIXES_VERSION } from "../services/cast/nameFixes";
import { lookupTitleFacts, TITLE_FACTS_VERSION } from "../services/youtube/titleFacts";
import { castFame } from "../services/cast/fame";
import { applyStoryMapEdit, type StoryMapEdit } from "../services/story-map/edit";
import { loadShots } from "../services/shots/store";
import { checkAuth } from "../utils/auth";
import { normalizeShowInfo } from "../services/show-info";

const dynamoClient = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(dynamoClient);

const TABLE_NAME = process.env.TABLE_NAME!;

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
};
const reply = (statusCode: number, body: unknown) => ({
  statusCode,
  headers: JSON_HEADERS,
  body: JSON.stringify(body),
});

/**
 * Poster art (TMDB):
 *   GET  /assets/{id}/poster-search?q=   results for q, or for the title when q is empty
 *   POST /assets/{id}/poster {auto: true}     pick an exact name match, if any
 *   POST /assets/{id}/poster {posterUrl}      use this TMDB image (null removes it)
 */
async function handlePoster(
  assetId: string,
  method: string,
  path: string,
  query: Record<string, string | undefined> | null,
  rawBody: string | null,
) {
  const res = await docClient.send(new GetCommand({ TableName: TABLE_NAME, Key: { assetId } }));
  const asset = res.Item;
  if (!asset) return reply(404, { error: "Title not found" });
  const series = typeof asset.showInfo?.series === "string" ? asset.showInfo.series : "";
  const base = posterSearchQuery(series || asset.title || asset.originalName || "");
  const kind = kindForCategory(asset.category);

  if (method === "GET" && path.endsWith("/poster-search")) {
    const q = (query?.q ?? "").trim();
    // Default to what the lookup worked out the title is, when it did
    const identified = asset.posterIdentified as IdentifiedTitle | undefined;
    const known = identified?.name && identified.confidence !== "low" ? identified : null;
    const defaultQuery = known?.name || base.query;
    const results = q
      ? await searchPosters(q, { kind: "any" })
      : await searchPosters(defaultQuery, {
          year: known ? known.year : base.year,
          kind: known && known.kind !== "unknown" ? known.kind : kind,
        });
    return reply(200, { query: q || defaultQuery, results });
  }

  if (method === "POST" && path.endsWith("/poster")) {
    const body = JSON.parse(rawBody || "{}") as { auto?: unknown; posterUrl?: unknown; tmdbId?: unknown };
    const now = new Date().toISOString();
    if (body.auto === true) {
      const lookup = Number(asset.posterLookup ?? (asset.posterChecked ? 1 : 0));
      if (asset.posterUrl || asset.posterRemoved || lookup >= POSTER_LOOKUP_VERSION) {
        return reply(200, { posterUrl: asset.posterUrl ?? null });
      }
      // 1. The cleaned-up name, exact match only
      let match: PosterResult | null = null;
      if (base.query) {
        const results = await searchPosters(base.query, { year: base.year, kind });
        match = confidentMatch(base.query, base.year, results);
      }
      // 2. Work out what the title really is (episode names, export file
      //    names…) from the name, show info and dialogue, then search for that
      let identified: IdentifiedTitle | null = null;
      if (!match) {
        let dialogue = "";
        if (typeof asset.transcriptionUrl === "string" && asset.transcriptionUrl.startsWith("s3://")) {
          try {
            dialogue = dialogueSample(await fetchTranscriptFromS3(asset.transcriptionUrl));
          } catch (err) {
            console.warn("No transcript for poster lookup:", err);
          }
        }
        try {
          identified = await identifyTitle({
            title: String(asset.title ?? ""),
            originalName: typeof asset.originalName === "string" ? asset.originalName : undefined,
            showInfo: asset.showInfo ?? null,
            category: typeof asset.category === "string" ? asset.category : null,
            dialogue,
          });
        } catch (err) {
          console.warn("Title identification failed:", err);
        }
        if (identified?.name && identified.confidence !== "low") {
          const idKind = identified.kind === "unknown" ? "any" : identified.kind;
          match = matchIdentified(identified, await searchPosters(identified.name, { year: identified.year, kind: idKind }));
          if (!match && identified.year) {
            match = matchIdentified(identified, await searchPosters(identified.name, { kind: idKind }));
          }
        }
      }
      await docClient.send(
        new UpdateCommand({
          TableName: TABLE_NAME,
          Key: { assetId },
          UpdateExpression: match
            ? "SET posterUrl = :p, posterTmdbId = :i, posterChecked = :t, posterLookup = :v, posterIdentified = :id, updatedAt = :u"
            : "SET posterChecked = :t, posterLookup = :v, posterIdentified = :id, updatedAt = :u",
          ConditionExpression: "attribute_exists(assetId)",
          ExpressionAttributeValues: {
            ":t": true,
            ":v": POSTER_LOOKUP_VERSION,
            ":id": identified,
            ":u": now,
            ...(match ? { ":p": match.posterUrl, ":i": `${match.mediaType}/${match.tmdbId}` } : {}),
          },
        }),
      );
      return reply(200, { posterUrl: match?.posterUrl ?? null, identified });
    }
    if (body.posterUrl === null) {
      await docClient.send(
        new UpdateCommand({
          TableName: TABLE_NAME,
          Key: { assetId },
          UpdateExpression: "SET posterChecked = :t, posterRemoved = :t, updatedAt = :u REMOVE posterUrl, posterTmdbId",
          ExpressionAttributeValues: { ":t": true, ":u": now },
        }),
      );
      return reply(200, { posterUrl: null });
    }
    if (!isTmdbPosterUrl(body.posterUrl)) return reply(400, { error: "posterUrl must be a TMDB image" });
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: { assetId },
        UpdateExpression: "SET posterUrl = :p, posterTmdbId = :i, posterChecked = :t, updatedAt = :u REMOVE posterRemoved",
        ConditionExpression: "attribute_exists(assetId)",
        ExpressionAttributeValues: {
          ":p": body.posterUrl,
          ":i": typeof body.tmdbId === "string" ? body.tmdbId : null,
          ":t": true,
          ":u": now,
        },
      }),
    );
    return reply(200, { posterUrl: body.posterUrl });
  }
  return reply(404, { error: "Not found" });
}

/**
 * Joining title `childId` under `requestedId`: nest under that title's top
 * title (groups stay one level deep), and never under itself.
 */
async function resolveParent(
  childId: string,
  requestedId: string,
): Promise<{ id: string } | { error: string; status: number }> {
  let id = requestedId;
  for (let hop = 0; hop < 10; hop++) {
    if (id === childId) return { error: "A title can't be joined under itself or one of its own titles", status: 400 };
    const res = await docClient.send(
      new GetCommand({ TableName: TABLE_NAME, Key: { assetId: id }, ProjectionExpression: "assetId, parentTitleId" }),
    );
    if (!res.Item) return { error: "That title no longer exists", status: 404 };
    const next = res.Item.parentTitleId;
    if (typeof next !== "string" || !next) return { id };
    id = next;
  }
  return { error: "Those titles are nested too deeply", status: 400 };
}

const FAILED = ["SPLIT_FAILED", "INDEX_FAILED", "FAILED", "failed"];
const UNFINISHED = ["SPLITTING", "SPLIT_COMPLETE", "INDEXING"];

async function reprocess(assetId: string) {
  const res = await docClient.send(new GetCommand({ TableName: TABLE_NAME, Key: { assetId } }));
  const asset = res.Item;
  if (!asset) return reply(404, { error: "Title not found" });
  const status = String(asset.status ?? "");
  const idleMs = Date.now() - Date.parse(String(asset.updatedAt ?? ""));
  if (!FAILED.includes(status) && !(UNFINISHED.includes(status) && idleMs > 60 * 60 * 1000)) {
    return reply(409, { error: status === "READY" ? "This title is ready" : "This title is still processing" });
  }
  const s3Url = typeof asset.s3VideoUrl === "string" ? asset.s3VideoUrl : "";
  const key = s3Url.replace(/^s3:\/\/[^/]+\//, "") || (typeof asset.key === "string" ? asset.key : "") || `raw/${assetId}.mp4`;
  const bucket = /^s3:\/\/([^/]+)\//.exec(s3Url)?.[1] ?? process.env.BUCKET_NAME ?? "";
  if (!process.env.START_INDEXING_FUNCTION_NAME) return reply(503, { error: "Processing can't be restarted here" });
  // Start over: no chunks, retries or error from the last attempt
  await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { assetId },
      UpdateExpression: "SET #s = :s, updatedAt = :u REMOVE #e, chunks, pendingChunks, indexRetries, splitAttempts, twelveLabsTaskId",
      ExpressionAttributeNames: { "#s": "status", "#e": "error" },
      ExpressionAttributeValues: { ":s": "PROCESSING", ":u": new Date().toISOString() },
    }),
  );
  await new LambdaClient({}).send(
    new InvokeCommand({
      FunctionName: process.env.START_INDEXING_FUNCTION_NAME,
      InvocationType: "Event",
      Payload: Buffer.from(JSON.stringify({ Records: [{ s3: { bucket: { name: bucket }, object: { key } } }] })),
    }),
  );
  return reply(202, { ok: true });
}

/**
 * GET  /assets/{assetId}/story-map → { status, error?, map? }
 * POST /assets/{assetId}/story-map → rebuild it (runs in the background)
 */
async function handleStoryMap(assetId: string, method: string, rawBody: string | null) {
  const res = await docClient.send(
    new GetCommand({
      TableName: TABLE_NAME,
      Key: { assetId },
      // Names, in case any is a DynamoDB reserved word
      ProjectionExpression: "assetId, storyMapStatus, storyMapError, storyMapUpdatedAt, transcriptionUrl, shotsStatus, shotCount, posterTmdbId, #title, originalName, #category, nameFixes, nameFixesVersion, nameFixesAt, parentTitleId, titleFacts",
      ExpressionAttributeNames: { "#title": "title", "#category": "category" },
    }),
  );
  const asset = res.Item;
  if (!asset) return reply(404, { error: "Title not found" });
  const body = (() => {
    try {
      return JSON.parse(rawBody || "{}") as Record<string, unknown>;
    } catch {
      return {};
    }
  })();
  // A producer's correction: merge, split or rename a unit
  if (method === "POST" && ["merge", "split", "edit"].includes(String(body.action))) {
    const bucket = process.env.BUCKET_NAME;
    const map = asset.storyMapStatus === "ready" && bucket ? await loadStoryMap(bucket, assetId) : null;
    if (!map || !bucket) return reply(409, { error: "This title has no Story Map to correct yet" });
    const next = applyStoryMapEdit(map, body as unknown as StoryMapEdit);
    if ("error" in next) return reply(400, { error: next.error });
    await saveStoryMap(bucket, next);
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: { assetId },
        UpdateExpression: "SET storyMapUnits = :n, storyMapUpdatedAt = :u",
        ExpressionAttributeValues: { ":n": next.units.length, ":u": new Date().toISOString() },
      }),
    );
    return reply(200, { status: "ready", map: next });
  }
  // A producer's spelling for a misheard name, for this title and its whole series
  if (method === "POST" && body.action === "addNameFix" && typeof body.from === "string" && typeof body.to === "string") {
    const from = body.from.trim();
    const to = body.to.trim();
    if (!/^\p{L}[\p{L}'’-]*$/u.test(from) || !/^\p{L}[\p{L}'’-]*$/u.test(to) || from === to) {
      return reply(400, { error: "Give one word as heard and one word as it should be spelled" });
    }
    if (!process.env.STORY_MAP_FUNCTION_NAME) return reply(503, { error: "Story maps are not set up here" });
    await new LambdaClient({}).send(
      new InvokeCommand({
        FunctionName: process.env.STORY_MAP_FUNCTION_NAME,
        InvocationType: "RequestResponse",
        Payload: Buffer.from(JSON.stringify({ assetId, nameFixes: { add: { from, to } } })),
      }),
    );
    return reply(200, { ok: true });
  }
  // Undo one cast-name fix ("Louis" was right after all)
  if (method === "POST" && body.action === "undoNameFix" && typeof body.from === "string") {
    if (!process.env.STORY_MAP_FUNCTION_NAME) return reply(503, { error: "Story maps are not set up here" });
    await new LambdaClient({}).send(
      new InvokeCommand({
        FunctionName: process.env.STORY_MAP_FUNCTION_NAME,
        InvocationType: "RequestResponse",
        Payload: Buffer.from(JSON.stringify({ assetId, nameFixes: { undo: body.from } })),
      }),
    );
    return reply(200, { ok: true });
  }
  if (method === "POST") {
    if (!process.env.STORY_MAP_FUNCTION_NAME) return reply(503, { error: "Story maps are not set up here" });
    if (!asset.transcriptionUrl) return reply(409, { error: "This title has no transcript yet" });
    await new LambdaClient({}).send(
      new InvokeCommand({
        FunctionName: process.env.STORY_MAP_FUNCTION_NAME,
        InvocationType: "Event",
        Payload: Buffer.from(JSON.stringify({ assetId, force: true })),
      }),
    );
    return reply(202, { status: "building" });
  }
  const status = (asset.storyMapStatus as string | undefined) ?? "none";
  const bucket = process.env.BUCKET_NAME;
  const map = status === "ready" && bucket ? await loadStoryMap(bucket, assetId) : null;
  const shots = asset.shotsStatus === "ready" && bucket ? await loadShots(bucket, assetId) : null;
  // Who plays each character and how famous they are, for the character index (cached per title).
  // Capped so a slow lookup never holds up the story itself.
  const cast =
    map && bucket
      ? await Promise.race([
          castFame(bucket, assetId, {
            posterRef: asset.posterTmdbId as string | undefined,
            characters: map.characters.map((c) => c.name),
            story: {
              title: String(asset.title ?? ""),
              originalName: typeof asset.originalName === "string" ? asset.originalName : undefined,
              category: typeof asset.category === "string" ? asset.category : null,
              logline: map.logline,
              dialogue: dialogueSample(map.sentences, 3000),
            },
          }).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000)),
        ])
      : null;
  // Once the cast is known, check the transcript for misheard cast names (once per title)
  const seriesAt = await (async () => {
    if (typeof asset.parentTitleId !== "string") return "";
    const p = await docClient.send(new GetCommand({ TableName: TABLE_NAME, Key: { assetId: asset.parentTitleId }, ProjectionExpression: "seriesNameFixesAt" }));
    return String(p.Item?.seriesNameFixesAt ?? "");
  })().catch(() => "");
  const seriesNewer = !!seriesAt && seriesAt > String(asset.nameFixesAt ?? "");
  if (
    cast?.members.length &&
    asset.transcriptionUrl &&
    process.env.STORY_MAP_FUNCTION_NAME &&
    (Number(asset.nameFixesVersion ?? 0) < NAME_FIXES_VERSION || seriesNewer)
  ) {
    const names = [
      ...new Set(
        cast.members.flatMap((m) => [m.character, m.performer]).filter((n): n is string => !!n && !/^(himself|herself|themselves|self)$/i.test(n)),
      ),
    ];
    try {
      await docClient.send(
        new UpdateCommand({
          TableName: TABLE_NAME,
          Key: { assetId },
          UpdateExpression: "SET nameFixesVersion = :v, nameFixesAt = :now",
          // Once per version, or once per new series spelling
          ConditionExpression: "attribute_not_exists(nameFixesVersion) OR nameFixesVersion < :v OR attribute_not_exists(nameFixesAt) OR nameFixesAt < :s",
          ExpressionAttributeValues: { ":v": NAME_FIXES_VERSION, ":now": new Date().toISOString(), ":s": seriesAt || "0" },
        }),
      );
      await new LambdaClient({}).send(
        new InvokeCommand({
          FunctionName: process.env.STORY_MAP_FUNCTION_NAME,
          InvocationType: "Event",
          Payload: Buffer.from(JSON.stringify({ assetId, nameFixes: { names } })),
        }),
      );
    } catch {
      /* another request started it */
    }
  }
  // Credits facts for YouTube descriptions (director, year, genres), once per TMDB match
  const factsRef = (cast as { ref?: string | null } | null)?.ref ?? (typeof asset.posterTmdbId === "string" ? asset.posterTmdbId : null);
  const storedFacts = asset.titleFacts as { ref?: string | null; version?: number } | undefined;
  if (factsRef && (storedFacts?.ref !== factsRef || Number(storedFacts?.version ?? 0) < TITLE_FACTS_VERSION)) {
    try {
      const facts = await lookupTitleFacts(factsRef);
      if (facts.name || facts.year) {
        await docClient.send(
          new UpdateCommand({
            TableName: TABLE_NAME,
            Key: { assetId },
            UpdateExpression: "SET titleFacts = :f",
            ExpressionAttributeValues: { ":f": facts },
          }),
        );
      }
    } catch {
      /* next visit tries again */
    }
  }
  return reply(200, {
    cast,
    nameFixes: Array.isArray(asset.nameFixes) ? asset.nameFixes : [],
    status,
    ...(asset.storyMapError ? { error: asset.storyMapError } : {}),
    updatedAt: asset.storyMapUpdatedAt ?? null,
    map,
    shots: { status: asset.shotsStatus ?? "none", count: asset.shotCount ?? null, cuts: shots?.cuts ?? [], loudness: shots?.loudness ?? [] },
  });
}

export const handler: APIGatewayProxyHandler = async (event) => {
  // 1. Auth Check
  const authResult = await checkAuth(event);
  if (authResult) return authResult;

  try {
    const assetId = event.pathParameters?.assetId;
    if (!assetId) {
      return {
        statusCode: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({ error: "Missing assetId" }),
      };
    }

    const method = String(
      (event as { requestContext?: { http?: { method?: string } } }).requestContext?.http?.method ??
        event.httpMethod ??
        "",
    ).toUpperCase();
    const path = String((event as { rawPath?: string }).rawPath ?? event.path ?? "");
    if (path.endsWith("/story-map")) {
      return await handleStoryMap(assetId, method, event.body);
    }
    if (path.endsWith("/poster") || path.endsWith("/poster-search")) {
      try {
        return await handlePoster(assetId, method, path, event.queryStringParameters ?? null, event.body);
      } catch (err) {
        if (err instanceof PosterArtNotConfigured) return reply(503, { error: err.message, code: "POSTERS_NOT_CONFIGURED" });
        console.error("Poster art failed:", err);
        return reply(502, { error: err instanceof Error ? err.message : "Poster search failed" });
      }
    }

    // The display name lives in the top-level `title`, which listAssetsStatus
    // reads. (It used to be written into `metadata`, so renames reverted.)
    // `showInfo` (series, season, episode…) feeds AEO metadata; either field
    // may be sent alone.
    // `category` (movie | sports | tv | documentary | social, or null to clear) groups
    // the title on the home page.
    const body = JSON.parse(event.body || "{}") as {
      title?: unknown;
      showInfo?: unknown;
      category?: unknown;
      parentTitleId?: unknown;
    };
    // Try again: restart processing for a title that failed, or has sat unfinished for an hour
    if ((body as { reprocess?: unknown }).reprocess === true) {
      return await reprocess(assetId);
    }
    // Join: show this title under another one (null takes it back out)
    const hasParent = body.parentTitleId !== undefined;
    let parentTitleId: string | null = null;
    if (hasParent) {
      if (body.parentTitleId !== null && (typeof body.parentTitleId !== "string" || !body.parentTitleId)) {
        return reply(400, { error: "parentTitleId must be a title id or null" });
      }
      if (typeof body.parentTitleId === "string") {
        const root = await resolveParent(assetId, body.parentTitleId);
        if ("error" in root) return reply(root.status, { error: root.error });
        parentTitleId = root.id;
      }
    }
    const hasTitle = body.title !== undefined;
    const hasShowInfo = body.showInfo !== undefined;
    const hasCategory = body.category !== undefined;
    const category = hasCategory ? normalizeAssetCategory(body.category) : null;
    if (
      (!hasTitle && !hasShowInfo && !hasCategory && !hasParent) ||
      (hasCategory && body.category !== null && !category) ||
      (hasTitle && (typeof body.title !== "string" || !body.title.trim())) ||
      (hasShowInfo &&
        (body.showInfo === null || typeof body.showInfo !== "object"))
    ) {
      return {
        statusCode: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify({
          error: "Send a non-empty title, a showInfo object, or a category (movie, sports, tv, documentary, social)",
        }),
      };
    }

    const sets = ["updatedAt = :u"];
    const names: Record<string, string> = {};
    const values: Record<string, unknown> = { ":u": new Date().toISOString() };
    if (hasTitle) {
      sets.push("#title = :t");
      names["#title"] = "title";
      values[":t"] = (body.title as string).trim();
    }
    const showInfo = hasShowInfo ? normalizeShowInfo(body.showInfo) : undefined;
    if (showInfo) {
      sets.push("showInfo = :s");
      values[":s"] = showInfo;
    }
    const removes: string[] = [];
    if (hasCategory) {
      names["#cat"] = "category";
      if (category) {
        sets.push("#cat = :c");
        values[":c"] = category;
      } else {
        removes.push("#cat");
      }
    }

    if (hasParent) {
      if (parentTitleId) {
        sets.push("parentTitleId = :pt");
        values[":pt"] = parentTitleId;
      } else {
        removes.push("parentTitleId");
      }
    }

    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: { assetId },
        UpdateExpression: `SET ${sets.join(", ")}${removes.length ? ` REMOVE ${removes.join(", ")}` : ""}`,
        ConditionExpression: "attribute_exists(assetId)",
        ...(Object.keys(names).length ? { ExpressionAttributeNames: names } : {}),
        ExpressionAttributeValues: values,
      }),
    );

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
      body: JSON.stringify({
        success: true,
        ...(showInfo ? { showInfo } : {}),
        ...(hasCategory ? { category } : {}),
        ...(hasParent ? { parentTitleId } : {}),
      }),
    };
  } catch (error) {
    console.error("Error updating asset:", error);
    return {
      statusCode: 500,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
      body: JSON.stringify({ error: "Failed to update asset" }),
    };
  }
};

