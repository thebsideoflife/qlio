import { useCallback, useEffect, useRef, useState } from "react";
import { listProjects, type ProjectSummary } from "@/services/api";
import { ensureAssetThumbnailsOnce } from "@/lib/ensureThumbnails";
import type { Asset } from "@/store/assetsSlice";

const CONCURRENCY = 4;

export function isAssetReady(asset: Pick<Asset, "status">): boolean {
  return asset.status === "completed" || asset.status === "READY";
}

/**
 * Verticals (projects) for every ready title, loaded a few titles at a time.
 * Covers that are missing or stale are generated in the background and the
 * list refreshes when they land.
 */
export function useLibrary(assets: Asset[]) {
  const [projects, setProjects] = useState<Record<string, ProjectSummary[]>>({});
  const requested = useRef(new Set<string>());

  const load = useCallback(async (assetId: string) => {
    const list = await listProjects(assetId);
    setProjects((prev) => ({ ...prev, [assetId]: list }));
    const needsCovers = list.some((p) => p.segmentCount > 0 && (!p.thumbnailUrl || p.thumbnailStale));
    if (needsCovers) {
      try {
        await ensureAssetThumbnailsOnce(assetId);
        const fresh = await listProjects(assetId);
        setProjects((prev) => ({ ...prev, [assetId]: fresh }));
      } catch (err) {
        console.error("Failed to make vertical covers:", err);
      }
    }
  }, []);

  useEffect(() => {
    const queue = assets.filter((a) => isAssetReady(a) && !requested.current.has(a.id));
    if (queue.length === 0) return;
    for (const a of queue) requested.current.add(a.id);
    let next = 0;
    const worker = async () => {
      while (next < queue.length) {
        const asset = queue[next++];
        try {
          await load(asset.id);
        } catch (err) {
          console.error("Failed to load verticals:", err);
          requested.current.delete(asset.id);
        }
      }
    };
    void Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  }, [assets, load]);

  const removeProject = useCallback((assetId: string, projectId: string) => {
    setProjects((prev) => ({
      ...prev,
      [assetId]: (prev[assetId] ?? []).filter((p) => p.projectId !== projectId),
    }));
  }, []);

  const renameProject = useCallback((assetId: string, projectId: string, title: string) => {
    setProjects((prev) => ({
      ...prev,
      [assetId]: (prev[assetId] ?? []).map((p) => (p.projectId === projectId ? { ...p, title } : p)),
    }));
  }, []);

  return {
    projects,
    loaded: (assetId: string) => assetId in projects,
    removeProject,
    renameProject,
  };
}
