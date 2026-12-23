/**
 * What the IQ rail needs to know about the title before anyone picks a
 * setting: its Story Map, what kind of title it is, and the runbook a cut of
 * it follows. Polls while the Story Map is still being built.
 */
import { useCallback, useEffect, useState } from "react";
import {
  getAsset,
  getStoryMap,
  rebuildStoryMap,
  resolveRunbook,
  updateAsset,
  type ResolvedRunbook,
  type StoryMapResponse,
} from "@/services/api";
import type { AssetCategory } from "@/lib/assetCategory";

export type TitleKind = "movie" | "tv" | "documentary" | "social" | "sports";

export const KIND_LABEL: Record<TitleKind, string> = {
  movie: "Feature film",
  tv: "TV episode",
  documentary: "Documentary",
  social: "Social video",
  sports: "Sports",
};

export interface StoryContext {
  story: StoryMapResponse | null;
  /** What kind of title this is, once known; null means ask. */
  kind: TitleKind | null;
  /** How we know it. */
  kindSource: "category" | "identified" | null;
  title: string | null;
  year: string | null;
  runbook: ResolvedRunbook | null;
  setKind: (kind: TitleKind) => Promise<void>;
  rebuild: () => Promise<void>;
  refresh: () => void;
}

interface AssetInfo {
  category?: AssetCategory | null;
  title?: string;
  posterIdentified?: { kind?: string; name?: string | null; year?: string | null; confidence?: string } | null;
  showInfo?: { year?: string | number } | null;
}

export function useStoryContext(assetId: string | null): StoryContext {
  const [story, setStory] = useState<StoryMapResponse | null>(null);
  const [asset, setAsset] = useState<AssetInfo | null>(null);
  const [runbook, setRunbook] = useState<ResolvedRunbook | null>(null);
  const [tick, setTick] = useState(0);

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!assetId) return;
    let alive = true;
    getAsset(assetId)
      .then((a: AssetInfo) => alive && setAsset(a))
      .catch(() => alive && setAsset({}));
    return () => {
      alive = false;
    };
  }, [assetId, tick]);

  useEffect(() => {
    if (!assetId) return;
    let alive = true;
    let timer: number | undefined;
    const load = () =>
      getStoryMap(assetId)
        .then((r) => {
          if (!alive) return;
          setStory(r);
          if (r.status === "building") timer = window.setTimeout(load, 10_000);
        })
        .catch(() => alive && setStory({ status: "failed", error: "Couldn't load the story.", updatedAt: null, map: null }));
    void load();
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [assetId, tick]);

  const category = (asset?.category ?? null) as TitleKind | null;
  const identified = asset?.posterIdentified;
  const identifiedKind =
    identified && identified.confidence !== "low" && (identified.kind === "movie" || identified.kind === "tv") ? (identified.kind as TitleKind) : null;
  const kind = category ?? identifiedKind;

  useEffect(() => {
    if (!assetId || !asset) return;
    let alive = true;
    resolveRunbook({ category: kind, assetId })
      .then((r) => alive && setRunbook(r))
      .catch(() => alive && setRunbook(null));
    return () => {
      alive = false;
    };
  }, [assetId, asset, kind]);

  const setKind = useCallback(
    async (next: TitleKind) => {
      if (!assetId) return;
      setAsset((a) => ({ ...(a ?? {}), category: next as AssetCategory }));
      await updateAsset(assetId, { category: next as AssetCategory });
    },
    [assetId],
  );

  const rebuild = useCallback(async () => {
    if (!assetId) return;
    setStory((s) => (s ? { ...s, status: "building" } : { status: "building", updatedAt: null, map: null }));
    await rebuildStoryMap(assetId);
    window.setTimeout(refresh, 4000);
  }, [assetId, refresh]);

  const year = identified?.year ?? (asset?.showInfo?.year != null ? String(asset.showInfo.year) : null);
  return {
    story,
    kind,
    kindSource: category ? "category" : identifiedKind ? "identified" : null,
    title: identified?.name ?? asset?.title ?? null,
    year,
    runbook,
    setKind,
    rebuild,
    refresh,
  };
}
