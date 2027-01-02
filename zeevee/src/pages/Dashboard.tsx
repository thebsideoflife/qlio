import { reprocessAsset } from "@/services/api";
import { useEffect, useMemo, useState, useCallback } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Loader2, Upload } from "lucide-react";
import { pollAssetStatuses, removeAsset, updateAsset as updateAssetInStore } from "@/store/assetsSlice";
import type { Asset } from "@/store/assetsSlice";
import type { RootState, AppDispatch } from "@/store/store";
import { createProject, deleteAsset, deleteProject, setPosterArt, updateAsset, updateProject } from "@/services/api";
import { PosterPicker } from "@/components/home/PosterPicker";
import { JoinDialog } from "@/components/home/JoinDialog";
import { groupTitles } from "@/lib/titleGroups";
import type { ProjectSummary } from "@/services/api";
import { getRecentAssets, touchRecentAsset } from "@/components/dashboard/recentAssets";
import { ASSET_CATEGORIES, CATEGORY_LABELS, type AssetCategory } from "@/lib/assetCategory";
import { PosterRow } from "@/components/home/PosterRow";
import {
  AddPoster,
  PosterSkeleton,
  TitleGroupPoster,
  TitlePoster,
  VerticalPoster,
  type TitleActions,
} from "@/components/home/Posters";
import { Plus } from "lucide-react";
import { isAssetReady, useLibrary } from "@/components/home/useLibrary";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const TERMINAL_STATUSES = new Set(["completed", "READY", "failed"]);

// Automatic poster lookups this session; stop if the TMDB key isn't set up.
const posterTried = new Set<string>();
let postersUnavailable = false;

/** What the add tile at the end of each row uploads. */
const ADD_LABELS: Record<AssetCategory, { first: string; more: string }> = {
  movie: { first: "Upload your first movie", more: "Upload a movie" },
  sports: { first: "Upload your first game", more: "Upload a game" },
  tv: { first: "Upload your first episode", more: "Upload an episode" },
  documentary: { first: "Upload your first documentary", more: "Upload a documentary" },
  social: { first: "Upload your first social video", more: "Upload a social video" },
};

type RowKey = AssetCategory | "unsorted";

function openUpload(category?: AssetCategory) {
  window.dispatchEvent(new CustomEvent("open-upload-wizard", { detail: { category } }));
}

type Tile =
  | { kind: "vertical"; asset: Asset; project: ProjectSummary; rank: number }
  | { kind: "group"; asset: Asset; members: Asset[]; projects: ProjectSummary[]; rank: number }
  | { kind: "title"; asset: Asset; rank: number };

export default function Dashboard() {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const query = (params.get("q") ?? "").trim().toLowerCase();
  const { items: assets, loading, error, initialLoadDone } = useSelector((s: RootState) => s.assets);
  const library = useLibrary(assets);
  const [creatingFor, setCreatingFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ asset: Asset; project: ProjectSummary; title: string } | null>(null);
  const [deletingVertical, setDeletingVertical] = useState<{ asset: Asset; project: ProjectSummary } | null>(null);
  const [deletingTitle, setDeletingTitle] = useState<Asset | null>(null);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [joinFor, setJoinFor] = useState<string | null>(null);
  const [posterFor, setPosterFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    dispatch(pollAssetStatuses());
  }, [dispatch]);

  // Keep polling while anything is uploading or processing
  const anyBusy = assets.some((a) => !TERMINAL_STATUSES.has(a.status));
  useEffect(() => {
    if (!initialLoadDone || !anyBusy) return;
    const interval = setInterval(() => dispatch(pollAssetStatuses()), 15_000);
    return () => clearInterval(interval);
  }, [dispatch, initialLoadDone, anyBusy]);

  // Poster art: look up an exact-match poster once for each title without one
  useEffect(() => {
    if (!initialLoadDone || postersUnavailable) return;
    const todo = assets.filter((a) => !a.posterUrl && !a.posterChecked && !posterTried.has(a.id));
    if (todo.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const asset of todo) {
        if (cancelled || postersUnavailable) break;
        posterTried.add(asset.id);
        try {
          const { posterUrl } = await setPosterArt(asset.id, { auto: true });
          dispatch(updateAssetInStore({ id: asset.id, updates: { posterUrl, posterChecked: true } }));
        } catch (err) {
          if ((err as { response?: { status?: number } }).response?.status === 503) postersUnavailable = true;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [assets, initialLoadDone, dispatch]);

  const openVertical = useCallback(
    (asset: Asset, projectId: string) => {
      touchRecentAsset(asset.id);
      navigate(`/editor/${projectId}`);
    },
    [navigate],
  );

  const titleActions: TitleActions = useMemo(
    () => ({
      onNewVertical: async (asset) => {
        if (!isAssetReady(asset)) return;
        setCreatingFor(asset.id);
        try {
          const result = await createProject(asset.id, {});
          if (result?.projectId) openVertical(asset, result.projectId);
        } catch (err) {
          console.error("Failed to create vertical:", err);
          setActionError("Couldn't create the cut. Try again.");
        } finally {
          setCreatingFor(null);
        }
      },
      onSetCategory: async (asset, category) => {
        const previous = asset.category ?? null;
        dispatch(updateAssetInStore({ id: asset.id, updates: { category } }));
        try {
          await updateAsset(asset.id, { category });
        } catch (err) {
          console.error("Failed to change type:", err);
          dispatch(updateAssetInStore({ id: asset.id, updates: { category: previous } }));
          setActionError("Couldn't change the type. Try again.");
        }
      },
      onDeleteTitle: (asset) => setDeletingTitle(asset),
      onRetry: async (asset) => {
        dispatch(updateAssetInStore({ id: asset.id, updates: { status: "PROCESSING", processingError: undefined, updatedAt: new Date().toISOString() } }));
        try {
          await reprocessAsset(asset.id);
        } catch (err) {
          const e = err as { response?: { data?: { error?: string } } };
          setActionError(e.response?.data?.error ?? "Couldn't restart processing. Try again.");
        }
      },
      onChoosePoster: (asset) => setPosterFor(asset.id),
      onJoin: (asset) => setJoinFor(asset.id),
      onUnjoin: async (asset) => {
        const previous = asset.parentTitleId ?? null;
        dispatch(updateAssetInStore({ id: asset.id, updates: { parentTitleId: null } }));
        try {
          await updateAsset(asset.id, { parentTitleId: null });
        } catch (err) {
          console.error("Failed to remove from group:", err);
          dispatch(updateAssetInStore({ id: asset.id, updates: { parentTitleId: previous } }));
          setActionError("Couldn't take that title out. Try again.");
        }
      },
      parentName: (asset) => {
        const parent = asset.parentTitleId ? assets.find((a) => a.id === asset.parentTitleId) : undefined;
        return parent ? parent.series || parent.title : null;
      },
    }),
    [dispatch, openVertical, assets],
  );

  // Build the rows: per type, titles waiting for a first vertical lead (they
  // need something from you), then verticals, most recently opened title first.
  const rows = useMemo(() => {
    const recent = getRecentAssets();
    const matches = (...texts: Array<string | undefined>) =>
      !query || texts.some((t) => t && t.toLowerCase().includes(query));
    const byRow = new Map<RowKey, Tile[]>();
    const titlesPerRow = new Map<RowKey, number>();
    const newestFirst = (list: ProjectSummary[]) =>
      [...list].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    for (const { root, members } of groupTitles(assets)) {
      // Joined titles ride in their top title's row and tile
      const key: RowKey = root.category ?? "unsorted";
      titlesPerRow.set(key, (titlesPerRow.get(key) ?? 0) + 1);
      const list = byRow.get(key) ?? [];
      byRow.set(key, list);
      const rankOf = (a: Asset) => recent[a.id] || new Date(a.createdAt).getTime();

      if (members.length > 1) {
        const anyTitleMatches = members.some((m) => matches(m.title, m.series));
        const projects = newestFirst(
          members.flatMap((m) => {
            const verticals = library.projects[m.id] ?? [];
            return matches(m.title, m.series) ? verticals : verticals.filter((p) => matches(p.title));
          }),
        );
        if (anyTitleMatches || projects.length > 0) {
          list.push({ kind: "group", asset: root, members, projects, rank: Math.max(...members.map(rankOf)) });
        }
        continue;
      }

      const asset = root;
      const assetRank = rankOf(asset);
      const verticals = library.projects[asset.id];
      if (verticals && verticals.length > 0) {
        // One poster per title; several verticals nest under it
        const newest = newestFirst(matches(asset.title, asset.series) ? verticals : verticals.filter((p) => matches(p.title)));
        if (newest.length === 1) {
          list.push({ kind: "vertical", asset, project: newest[0], rank: assetRank });
        } else if (newest.length > 1) {
          list.push({ kind: "group", asset, members, projects: newest, rank: assetRank });
        }
      } else if (!isAssetReady(asset) || library.loaded(asset.id)) {
        if (matches(asset.title, asset.series)) list.push({ kind: "title", asset, rank: Number.MAX_SAFE_INTEGER - assetRank });
      }
    }
    for (const list of byRow.values()) {
      list.sort((a, b) => (a.kind === b.kind ? b.rank - a.rank : a.kind === "title" ? -1 : 1));
    }
    // Row with the most titles first so the page always opens on something
    // (titles are known at once, so rows don't jump while verticals load);
    // then the most posters; ties and empty rows keep the usual order.
    const order: RowKey[] = [...ASSET_CATEGORIES, "unsorted"];
    return order
      .map((key, index) => ({ key, index, tiles: byRow.get(key) ?? [] }))
      .filter((row) => (query ? row.tiles.length > 0 : row.key !== "unsorted" || row.tiles.length > 0))
      .sort(
        (a, b) =>
          (titlesPerRow.get(b.key) ?? 0) - (titlesPerRow.get(a.key) ?? 0) ||
          b.tiles.length - a.tiles.length ||
          a.index - b.index,
      );
  }, [assets, library, query]);

  const stillLoading = assets.some((a) => isAssetReady(a) && !library.loaded(a.id));

  const confirmRename = async () => {
    if (!renaming) return;
    const title = renaming.title.trim();
    if (!title) return;
    const { asset, project } = renaming;
    library.renameProject(asset.id, project.projectId, title);
    setRenaming(null);
    try {
      await updateProject(project.projectId, { title });
    } catch (err) {
      console.error("Failed to rename vertical:", err);
      library.renameProject(asset.id, project.projectId, project.title);
      setActionError("Couldn't rename the cut. Try again.");
    }
  };

  const confirmDeleteVertical = async () => {
    if (!deletingVertical) return;
    setBusy(true);
    try {
      await deleteProject(deletingVertical.project.projectId);
      library.removeProject(deletingVertical.asset.id, deletingVertical.project.projectId);
      setDeletingVertical(null);
    } catch (err) {
      console.error("Failed to delete vertical:", err);
      setActionError("Couldn't delete the cut. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const confirmDeleteTitle = async () => {
    if (!deletingTitle) return;
    setBusy(true);
    try {
      await deleteAsset(deletingTitle.id);
      dispatch(removeAsset(deletingTitle.id));
      setDeletingTitle(null);
    } catch (err) {
      console.error("Failed to delete title:", err);
      setActionError("Couldn't delete the title. Try again.");
    } finally {
      setBusy(false);
    }
  };

  if (loading && assets.length === 0) {
    return (
      <div className="h-full overflow-y-auto py-8 space-y-10">
        {[0, 1].map((r) => (
          <div key={r} className="px-5 sm:px-10">
            <div className="h-5 w-28 rounded bg-muted mb-3" />
            <div className="flex gap-3 overflow-hidden">
              {Array.from({ length: 8 }, (_, i) => (
                <PosterSkeleton key={i} />
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 text-center px-6">
        <p className="font-medium">Your library didn't load.</p>
        <p className="text-sm text-muted-foreground">{error}</p>
        <Button variant="outline" size="sm" onClick={() => dispatch(pollAssetStatuses())}>
          Try again
        </Button>
      </div>
    );
  }

  if (assets.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-4 text-center px-6">
        <h1 className="text-2xl font-semibold tracking-tight">Start with a video</h1>
        <p className="text-muted-foreground max-w-sm">
          Upload a movie, game, episode or documentary. Qlio finds the moments and cuts them into microseries.
        </p>
        <Button size="lg" className="rounded-full" onClick={() => openUpload()}>
          <Upload className="h-4 w-4 mr-2" />
          Upload a video
        </Button>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto py-8 space-y-10">
      {actionError && (
        <div className="mx-5 sm:mx-10 rounded-lg border border-red-500/30 bg-red-500/5 px-4 py-2.5 text-sm flex items-center justify-between gap-4">
          <span>{actionError}</span>
          <button className="text-xs font-semibold underline" onClick={() => setActionError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {query && rows.length === 0 && (
        <p className="px-5 sm:px-10 text-muted-foreground">
          Nothing matches “{params.get("q")}”. Try a title, series or cut name.
        </p>
      )}

      {rows.map((row) => {
        const label = row.key === "unsorted" ? "Needs a type" : CATEGORY_LABELS[row.key];
        const verticalCount = row.tiles.reduce(
          (n, t) => n + (t.kind === "vertical" ? 1 : t.kind === "group" ? t.projects.length : 0),
          0,
        );
        return (
          <PosterRow key={row.key} title={label} count={verticalCount}>
            {row.tiles.map((tile) =>
              tile.kind === "vertical" ? (
                <VerticalPoster
                  key={tile.project.projectId}
                  useTitlePoster
                  project={tile.project}
                  asset={tile.asset}
                  onOpen={() => openVertical(tile.asset, tile.project.projectId)}
                  onRename={() => setRenaming({ asset: tile.asset, project: tile.project, title: tile.project.title })}
                  onDelete={() => setDeletingVertical({ asset: tile.asset, project: tile.project })}
                  titleActions={titleActions}
                />
              ) : tile.kind === "group" ? (
                <TitleGroupPoster
                  key={tile.asset.id}
                  asset={tile.asset}
                  projects={tile.projects}
                  titleCount={tile.members.length}
                  onOpen={() => setOpenGroup(tile.asset.id)}
                  titleActions={titleActions}
                />
              ) : (
                <TitlePoster
                  key={tile.asset.id}
                  asset={tile.asset}
                  creating={creatingFor === tile.asset.id}
                  titleActions={titleActions}
                />
              ),
            )}
            {stillLoading && row.tiles.length === 0 && <PosterSkeleton />}
            {!query && row.key !== "unsorted" && (
              <AddPoster
                label={row.tiles.length === 0 ? ADD_LABELS[row.key as AssetCategory].first : ADD_LABELS[row.key as AssetCategory].more}
                onClick={() => openUpload(row.key as AssetCategory)}
              />
            )}
          </PosterRow>
        );
      })}

      {stillLoading && (
        <p className="px-5 sm:px-10 flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" /> Loading cuts
        </p>
      )}

      {(() => {
        const group = openGroup ? groupTitles(assets).find((g) => g.root.id === openGroup) : undefined;
        const asset = group?.root;
        const members = group?.members ?? [];
        const verticalsOf = (a: Asset) =>
          [...(library.projects[a.id] ?? [])].sort(
            (x, y) => new Date(y.createdAt).getTime() - new Date(x.createdAt).getTime(),
          );
        const total = members.reduce((n, m) => n + (library.projects[m.id]?.length ?? 0), 0);
        const newVerticalButton = (m: Asset, size: "sm" | "default") => (
          <Button
            size={size}
            variant={size === "sm" ? "outline" : "default"}
            className="rounded-full"
            disabled={creatingFor === m.id || !isAssetReady(m)}
            onClick={() => titleActions.onNewVertical(m)}
          >
            {creatingFor === m.id ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Plus className="h-4 w-4 mr-1.5" />}
            New Cut
          </Button>
        );
        const grid = (m: Asset) => {
          const verticals = verticalsOf(m);
          return verticals.length === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">
              {isAssetReady(m) ? "No cuts yet." : "Still processing."}
            </p>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-3 py-1 [&>div]:w-full">
              {verticals.map((p) => (
                <VerticalPoster
                  key={p.projectId}
                  project={p}
                  asset={m}
                  onOpen={() => openVertical(m, p.projectId)}
                  onRename={() => setRenaming({ asset: m, project: p, title: p.title })}
                  onDelete={() => setDeletingVertical({ asset: m, project: p })}
                  titleActions={titleActions}
                />
              ))}
            </div>
          );
        };
        return (
          <Dialog open={!!asset} onOpenChange={(o) => !o && setOpenGroup(null)}>
            <DialogContent className="sm:max-w-[760px] max-h-[85vh] flex flex-col">
              <DialogHeader>
                <DialogTitle className="pr-8">{asset?.series || asset?.title.replace(/\.(mp4|mov|m4v|mkv|webm)$/i, "")}</DialogTitle>
                <p className="text-sm text-muted-foreground">
                  {members.length > 1
                    ? `${members.length} titles, ${total} ${total === 1 ? "cut" : "cuts"}`
                    : `${asset?.series ? `${asset.title}: ` : ""}${total} ${total === 1 ? "cut" : "cuts"}`}
                </p>
              </DialogHeader>
              <div className="-mx-1 px-1 overflow-y-auto">
                {members.length > 1
                  ? members.map((m) => (
                      <section key={m.id} className="py-3 first:pt-1 border-b border-border last:border-b-0">
                        <div className="mb-2 flex items-center gap-3">
                          <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{m.title.replace(/\.(mp4|mov|m4v|mkv|webm)$/i, "")}</h3>
                          {m.id !== asset?.id && (
                            <Button variant="ghost" size="sm" onClick={() => titleActions.onUnjoin(m)}>
                              Remove from group
                            </Button>
                          )}
                          {newVerticalButton(m, "sm")}
                        </div>
                        {grid(m)}
                      </section>
                    ))
                  : asset && grid(asset)}
              </div>
              {members.length <= 1 && asset && <DialogFooter>{newVerticalButton(asset, "default")}</DialogFooter>}
            </DialogContent>
          </Dialog>
        );
      })()}

      <JoinDialog
        title={joinFor ? assets.find((a) => a.id === joinFor) ?? null : null}
        assets={assets}
        onClose={() => setJoinFor(null)}
        onJoin={async (child, parent) => {
          const previous = child.parentTitleId ?? null;
          dispatch(updateAssetInStore({ id: child.id, updates: { parentTitleId: parent.id } }));
          try {
            await updateAsset(child.id, { parentTitleId: parent.id });
          } catch (err) {
            dispatch(updateAssetInStore({ id: child.id, updates: { parentTitleId: previous } }));
            throw err;
          }
        }}
      />

      <PosterPicker
        asset={posterFor ? assets.find((a) => a.id === posterFor) ?? null : null}
        onClose={() => setPosterFor(null)}
        onChanged={(id, posterUrl) =>
          dispatch(updateAssetInStore({ id, updates: { posterUrl, posterChecked: true } }))
        }
      />

      <Dialog open={!!renaming} onOpenChange={(o) => !o && setRenaming(null)}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>Rename cut</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            value={renaming?.title ?? ""}
            onChange={(e) => renaming && setRenaming({ ...renaming, title: e.target.value })}
            onKeyDown={(e) => e.key === "Enter" && confirmRename()}
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRenaming(null)}>
              Cancel
            </Button>
            <Button onClick={confirmRename} disabled={!renaming?.title.trim()}>
              Save name
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deletingVertical} onOpenChange={(o) => !o && !busy && setDeletingVertical(null)}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>Delete “{deletingVertical?.project.title || "Untitled cut"}”?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">Its clips, captions and exports go with it. The source video stays.</p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeletingVertical(null)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={confirmDeleteVertical} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Delete cut"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deletingTitle} onOpenChange={(o) => !o && !busy && setDeletingTitle(null)}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>Delete “{deletingTitle?.title}”?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            This removes the source video and every cut made from it. It can't be undone.
          </p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeletingTitle(null)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={confirmDeleteTitle} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Delete title"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
