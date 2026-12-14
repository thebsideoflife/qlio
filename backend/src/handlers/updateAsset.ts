import { normalizeAssetCategory } from "../utils/assetCategory";
import { APIGatewayProxyHandler } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { BatchGetCommand, DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { randomUUID } from "crypto";
import { joinedTitle, MAX_JOIN_BYTES, validateJoinIds } from "../services/join";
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
import { checkAuth, getAuthenticatedUserId } from "../utils/auth";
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

const READY = new Set(["READY", "completed"]);

/**
 * POST /assets/{assetId}/join  { assetIds: [...in order], title?, category? }
 * Creates a new title (status JOINING) and starts the FFmpeg join; the
 * sources are left untouched.
 */
async function handleJoin(pathAssetId: string, rawBody: string | null, userId: string | null | undefined) {
  const body = JSON.parse(rawBody || "{}") as { assetIds?: unknown; title?: unknown; category?: unknown };
  const invalid = validateJoinIds(body.assetIds);
  if (invalid) return reply(400, { error: invalid });
  const ids = body.assetIds as string[];
  if (!ids.includes(pathAssetId)) return reply(400, { error: "The title you started from must be in the list" });
  if (!process.env.JOIN_FUNCTION_NAME || !process.env.BUCKET_NAME) return reply(503, { error: "Joining is not set up here yet" });

  const res = await docClient.send(
    new BatchGetCommand({ RequestItems: { [TABLE_NAME]: { Keys: ids.map((assetId) => ({ assetId })) } } }),
  );
  const found = new Map((res.Responses?.[TABLE_NAME] ?? []).map((item) => [item.assetId as string, item]));
  const sources = ids.map((id) => found.get(id));
  const names = sources.map((a, i) => String(a?.title || a?.originalName || ids[i]));
  for (let i = 0; i < ids.length; i++) {
    const a = sources[i];
    if (!a || (userId && a.userId && a.userId !== userId)) return reply(404, { error: "One of those titles no longer exists" });
    if (!READY.has(String(a.status))) return reply(409, { error: `"${names[i]}" is still processing. Join it once it is ready.` });
    if (typeof a.key !== "string" || !a.key) return reply(409, { error: `"${names[i]}" has no original video to join` });
  }
  const sizes = await Promise.all(
    sources.map((a) =>
      new S3Client({}).send(new HeadObjectCommand({ Bucket: process.env.BUCKET_NAME, Key: a!.key as string })).then((h) => h.ContentLength ?? 0),
    ),
  );
  if (sizes.reduce((x, y) => x + y, 0) > MAX_JOIN_BYTES) {
    return reply(413, { error: "Those titles are too large to join (over 9 GB together)" });
  }

  const now = new Date().toISOString();
  const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 200) : joinedTitle(names);
  const category = normalizeAssetCategory(body.category) ?? normalizeAssetCategory(sources[0]!.category);
  const assetId = randomUUID();
  const item: Record<string, unknown> = {
    assetId,
    status: "JOINING",
    joinStage: "queued",
    joinSources: sources.map((a, i) => ({ assetId: ids[i], key: a!.key, title: names[i] })),
    title,
    originalName: title,
    contentType: "video/mp4",
    format: "MP4",
    segmentCount: 0,
    createdAt: now,
    updatedAt: now,
    ...(category ? { category } : {}),
    ...(userId ? { userId } : {}),
  };
  await docClient.send(new PutCommand({ TableName: TABLE_NAME, Item: item, ConditionExpression: "attribute_not_exists(assetId)" }));
  await new LambdaClient({}).send(
    new InvokeCommand({
      FunctionName: process.env.JOIN_FUNCTION_NAME,
      InvocationType: "Event",
      Payload: Buffer.from(JSON.stringify({ mode: "start", assetId })),
    }),
  );
  return reply(202, { assetId, title, status: "JOINING" });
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
    if (method === "POST" && path.endsWith("/join")) {
      try {
        return await handleJoin(assetId, event.body, await getAuthenticatedUserId(event));
      } catch (err) {
        console.error("Join failed to start:", err);
        return reply(500, { error: err instanceof Error ? err.message : "Could not start the join" });
      }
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
    };
    const hasTitle = body.title !== undefined;
    const hasShowInfo = body.showInfo !== undefined;
    const hasCategory = body.category !== undefined;
    const category = hasCategory ? normalizeAssetCategory(body.category) : null;
    if (
      (!hasTitle && !hasShowInfo && !hasCategory) ||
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

