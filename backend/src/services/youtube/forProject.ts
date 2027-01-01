/**
 * Gathers what the series rules need for one cut (credits facts, cast, the
 * Story Map's people per part, misheard-name spellings, each part's metadata)
 * and builds its YouTube metadata. Used by "Publish to YouTube" and by the
 * export's YouTube file, so both say exactly the same thing.
 */
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { loadStoryMap } from "../story-map/store";
import type { StoredSegmentMetadata } from "../../types/segment-metadata";
import { buildSeriesMetadata, type BuiltSeries } from "./seriesMetadata";
import type { TitleFacts } from "./titleFacts";

const s3 = new S3Client({});

async function readCast(bucket: string, assetId: string): Promise<Array<{ character: string; performer: string | null }>> {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: `cast/${assetId}.json` }));
    const data = JSON.parse(await res.Body!.transformToString()) as { members?: Array<{ character?: string; performer?: string | null }> };
    return (data.members ?? []).filter((m) => m.character).map((m) => ({ character: m.character!, performer: m.performer ?? null }));
  } catch {
    return [];
  }
}

export interface CutPart {
  segmentId: string;
  part: number;
  title: string;
  startTime: number;
  endTime: number;
  durationSec: number;
}

export async function seriesMetadataForCut(p: {
  bucket: string;
  asset: Record<string, unknown>;
  titleName: string;
  vertical: boolean;
  parts: CutPart[];
  metadata: StoredSegmentMetadata[];
}): Promise<BuiltSeries> {
  const assetId = String(p.asset.assetId ?? "");
  const [map, cast] = await Promise.all([loadStoryMap(p.bucket, assetId).catch(() => null), readCast(p.bucket, assetId)]);
  const facts = (p.asset.titleFacts as TitleFacts | undefined) ?? null;
  const category = String(p.asset.category ?? "").toLowerCase();
  const kindHint: "movie" | "tv" = /film|movie/.test(category) ? "movie" : facts?.kind ?? (/tv|series|show|episode/.test(category) ? "tv" : "movie");

  // Who is on screen in each part, most present first
  const charactersIn = (start: number, end: number) => {
    const time = new Map<string, number>();
    for (const u of map?.units ?? []) {
      const overlap = Math.min(end, u.outerEnd) - Math.max(start, u.outerStart);
      if (overlap <= 0) continue;
      for (const w of u.who ?? []) time.set(w, (time.get(w) ?? 0) + overlap);
    }
    return [...time.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
  };
  const lead = charactersIn(0, Number.POSITIVE_INFINITY);

  // The credited name beats a file name ("Avatar", not "Avatar_720p_2GB.mp4")
  const looksLikeFile = /\.[a-z0-9]{2,4}$|_/i.test(p.titleName);
  const titleName = facts?.name && (looksLikeFile || facts.kind === "movie") ? facts.name : p.titleName.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/_/g, " ");
  return buildSeriesMetadata({
    titleName,
    facts,
    kindHint,
    logline: map?.logline ?? null,
    cast,
    altSpellings: (Array.isArray(p.asset.nameFixes) ? p.asset.nameFixes : []) as Array<{ from: string; to: string }>,
    leadCharacters: lead,
    vertical: p.vertical,
    parts: p.parts.map((x) => ({
      part: x.part,
      sceneTitle: x.title,
      durationSec: x.durationSec,
      characters: charactersIn(x.startTime, x.endTime),
      meta: p.metadata.find((m) => m.segmentId === x.segmentId),
    })),
  });
}
