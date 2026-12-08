import { normalizeAssetCategory } from "../utils/assetCategory";
import { APIGatewayProxyHandler } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  confidentMatch,
  isTmdbPosterUrl,
  kindForCategory,
  PosterArtNotConfigured,
  posterSearchQuery,
  searchPosters,
} from "../services/posterArt";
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
    const results = await searchPosters(q || base.query, { year: q ? null : base.year, kind: q ? "any" : kind });
    return reply(200, { query: q || base.query, results });
  }

  if (method === "POST" && path.endsWith("/poster")) {
    const body = JSON.parse(rawBody || "{}") as { auto?: unknown; posterUrl?: unknown; tmdbId?: unknown };
    const now = new Date().toISOString();
    if (body.auto === true) {
      if (asset.posterUrl || asset.posterChecked) return reply(200, { posterUrl: asset.posterUrl ?? null });
      let match = null;
      if (base.query) {
        const results = await searchPosters(base.query, { year: base.year, kind });
        match = confidentMatch(base.query, base.year, results);
      }
      await docClient.send(
        new UpdateCommand({
          TableName: TABLE_NAME,
          Key: { assetId },
          UpdateExpression: match
            ? "SET posterUrl = :p, posterTmdbId = :i, posterChecked = :t, updatedAt = :u"
            : "SET posterChecked = :t, updatedAt = :u",
          ConditionExpression: "attribute_exists(assetId)",
          ExpressionAttributeValues: {
            ":t": true,
            ":u": now,
            ...(match ? { ":p": match.posterUrl, ":i": `${match.mediaType}/${match.tmdbId}` } : {}),
          },
        }),
      );
      return reply(200, { posterUrl: match?.posterUrl ?? null });
    }
    if (body.posterUrl === null) {
      await docClient.send(
        new UpdateCommand({
          TableName: TABLE_NAME,
          Key: { assetId },
          UpdateExpression: "SET posterChecked = :t, updatedAt = :u REMOVE posterUrl, posterTmdbId",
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
        UpdateExpression: "SET posterUrl = :p, posterTmdbId = :i, posterChecked = :t, updatedAt = :u",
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

