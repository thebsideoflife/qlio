import { useState } from "react";
import { MoreHorizontal, Plus, Loader2, AlertCircle } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { ASSET_CATEGORIES, CATEGORY_NAMES, type AssetCategory } from "@/lib/assetCategory";
import type { Asset } from "@/store/assetsSlice";
import type { ProjectSummary } from "@/services/api";

export const POSTER_SIZE = "w-[132px] sm:w-[150px] xl:w-[164px] aspect-[9/16] shrink-0 snap-start";

/** Source frames are 16:9: place the 9:16 crop where the vertical's framing is. */
function objectPositionFor(focusX: number | undefined): string {
  const visible = (9 / 16) / (16 / 9);
  const centre = typeof focusX === "number" ? focusX : 0.5;
  const left = Math.max(0, Math.min(1 - visible, centre - visible / 2));
  return `${((left / (1 - visible)) * 100).toFixed(1)}% 50%`;
}

/** Poster art when the title has it, else the vertical's frame cropped to its framing. */
function Cover({ posterUrl, project }: { posterUrl?: string | null; project?: ProjectSummary }) {
  if (posterUrl) {
    return <img src={posterUrl} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />;
  }
  if (project?.thumbnailUrl) {
    return (
      <img
        src={project.thumbnailUrl}
        alt=""
        loading="lazy"
        className="absolute inset-0 h-full w-full object-cover"
        style={{ objectPosition: objectPositionFor(project.posterFocusX) }}
      />
    );
  }
  return <div className="absolute inset-0 animate-pulse bg-muted" />;
}

export interface TitleActions {
  onNewVertical: (asset: Asset) => void;
  onChoosePoster: (asset: Asset) => void;
  onSetCategory: (asset: Asset, category: AssetCategory | null) => void;
  onDeleteTitle: (asset: Asset) => void;
  /** Restart processing for a title that failed or stalled. */
  onRetry?: (asset: Asset) => void;
  onJoin: (asset: Asset) => void;
  onUnjoin: (asset: Asset) => void;
  /** Name of the title this one is joined under, if any. */
  parentName: (asset: Asset) => string | null;
}

function TitleMenuItems({ asset, actions, ready }: { asset: Asset; actions: TitleActions; ready: boolean }) {
  return (
    <>
      {ready && (
        <DropdownMenuItem onSelect={() => actions.onNewVertical(asset)}>New Cut from this title</DropdownMenuItem>
      )}
      {actions.parentName(asset) ? (
        <DropdownMenuItem onSelect={() => actions.onUnjoin(asset)}>Remove from “{actions.parentName(asset)}”</DropdownMenuItem>
      ) : (
        <DropdownMenuItem onSelect={() => actions.onJoin(asset)}>Join under another title…</DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={() => actions.onChoosePoster(asset)}>Poster art…</DropdownMenuItem>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>Type</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuRadioGroup
            value={asset.category ?? ""}
            onValueChange={(v) => actions.onSetCategory(asset, (v || null) as AssetCategory | null)}
          >
            {ASSET_CATEGORIES.map((c) => (
              <DropdownMenuRadioItem key={c} value={c}>
                {CATEGORY_NAMES[c]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem
        className="text-red-600 focus:text-red-600 dark:text-red-400"
        onSelect={() => actions.onDeleteTitle(asset)}
      >
        Delete title…
      </DropdownMenuItem>
    </>
  );
}

function MenuButton({ label }: { label: string }) {
  return (
    <DropdownMenuTrigger asChild>
      <button
        type="button"
        aria-label={label}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "absolute top-2 right-2 z-10 h-7 w-7 rounded-full flex items-center justify-center",
          "bg-black/55 text-white backdrop-blur-sm",
          "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100",
          "transition-opacity",
        )}
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>
    </DropdownMenuTrigger>
  );
}

/** A vertical: its cover cropped to 9:16, title and source under a soft fade. */
export function VerticalPoster({
  project,
  asset,
  onOpen,
  onRename,
  onDelete,
  titleActions,
  useTitlePoster = false,
}: {
  project: ProjectSummary;
  asset: Asset;
  onOpen: () => void;
  onRename: () => void;
  onDelete: () => void;
  titleActions: TitleActions;
  /** On the home rows the tile stands for the title: show its poster art. */
  useTitlePoster?: boolean;
}) {
  const sourceName = asset.series || asset.title;
  return (
    <div className={cn(POSTER_SIZE, "group relative")}>
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          "absolute inset-0 overflow-hidden rounded-lg bg-muted text-left",
          "ring-offset-2 ring-offset-background transition-transform duration-200 ease-out",
          "hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground",
        )}
      >
        <Cover posterUrl={useTitlePoster ? asset.posterUrl : null} project={project} />
        <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/85 via-black/40 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 p-3">
          <p className="text-[13px] font-semibold leading-snug text-white line-clamp-2">
            {project.title || "Untitled cut"}
          </p>
          <p className="mt-0.5 text-[11px] text-white/70 truncate">
            {sourceName} · {project.segmentCount} {project.segmentCount === 1 ? "clip" : "clips"}
          </p>
        </div>
      </button>
      <DropdownMenu>
        <MenuButton label={`More for ${project.title || "this cut"}`} />
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem onSelect={onOpen}>Open</DropdownMenuItem>
          <DropdownMenuItem onSelect={onRename}>Rename</DropdownMenuItem>
          <DropdownMenuItem className="text-red-600 focus:text-red-600 dark:text-red-400" onSelect={onDelete}>
            Delete cut…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="truncate text-xs font-normal text-muted-foreground">{asset.title}</DropdownMenuLabel>
          <TitleMenuItems asset={asset} actions={titleActions} ready />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Processing ended without a usable title (a failed split or indexing, or a plain failure). */
function isFailedStatus(status: string | undefined): boolean {
  return /^(failed|FAILED|SPLIT_FAILED|INDEX_FAILED)$/.test(status ?? "");
}

const STAGE_LABELS: Record<string, string> = {
  upload: "Uploading",
  transcription: "Transcribing",
  clip_selection: "Finding moments",
  reframing: "Reframing",
  captions: "Captioning",
  delivery: "Finishing",
};

/**
 * A title with no verticals yet: still uploading or processing, failed, or
 * ready for its first vertical. The title itself is the poster.
 */
export function TitlePoster({
  asset,
  creating,
  titleActions,
}: {
  asset: Asset;
  creating: boolean;
  titleActions: TitleActions;
}) {
  const ready = asset.status === "completed" || asset.status === "READY";
  const failed = isFailedStatus(asset.status);
  // Unfinished and untouched for six hours: something stopped, so offer a restart
  const [now] = useState(() => Date.now());
  const stalled =
    !ready &&
    !failed &&
    asset.status !== "uploading" &&
    !!asset.updatedAt &&
    now - Date.parse(asset.updatedAt) > 6 * 60 * 60 * 1000;
  const canRetry = (failed || stalled) && !!titleActions.onRetry;
  const progress =
    asset.status === "uploading" && typeof asset.uploadProgress === "number"
      ? asset.uploadProgress
      : asset.processing?.progress;
  const status = failed
    ? canRetry
      ? "Processing failed. Click to try again"
      : "Processing failed"
    : stalled && canRetry
      ? "Stalled. Click to try again"
    : ready
      ? "Ready"
      : asset.status === "uploading"
        ? `Uploading${typeof progress === "number" ? ` ${Math.round(progress)}%` : ""}`
        : (asset.processing?.stage && STAGE_LABELS[asset.processing.stage]) || "Processing";

  return (
    <div className={cn(POSTER_SIZE, "group relative")}>
      <button
        type="button"
        disabled={(!ready && !canRetry) || creating}
        onClick={() => (canRetry ? titleActions.onRetry?.(asset) : titleActions.onNewVertical(asset))}
        title={failed && asset.processingError ? asset.processingError : undefined}
        className={cn(
          "absolute inset-0 flex flex-col justify-between overflow-hidden rounded-lg border p-3 text-left",
          "bg-card transition-transform duration-200 ease-out",
          asset.posterUrl && "text-white border-transparent",
          ready || canRetry
            ? "border-border hover:scale-[1.03] hover:border-foreground/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
            : "border-dashed border-border cursor-default",
        )}
      >
        {asset.posterUrl && (
          <>
            <img src={asset.posterUrl} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
            <div className="absolute inset-0 bg-gradient-to-b from-black/60 via-black/25 to-black/80" />
          </>
        )}
        <div className="relative pr-8">
          <p className="text-[15px] font-semibold leading-tight tracking-tight line-clamp-4 break-words">
            {asset.series || asset.title}
          </p>
          {asset.series && (
            <p className={cn("mt-1 text-[11px] truncate", asset.posterUrl ? "text-white/70" : "text-muted-foreground")}>
              {asset.title}
            </p>
          )}
        </div>
        <div className="relative space-y-2">
          {!ready && !failed && typeof progress === "number" && (
            <div className="h-1 rounded-full bg-muted overflow-hidden">
              <div className="h-full bg-foreground/70 transition-[width]" style={{ width: `${Math.max(3, progress)}%` }} />
            </div>
          )}
          <p
            className={cn(
              "flex items-center gap-1.5 text-[11px]",
              failed ? "text-red-600 dark:text-red-400" : asset.posterUrl ? "text-white/80" : "text-muted-foreground",
            )}
          >
            {failed ? (
              <AlertCircle className="h-3 w-3" />
            ) : !ready ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : null}
            {status}
          </p>
          {ready && (
            <span className="inline-flex items-center gap-1 rounded-full bg-foreground px-2.5 py-1 text-[11px] font-semibold text-background">
              {creating ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
              Make a cut
            </span>
          )}
        </div>
      </button>
      <DropdownMenu>
        <MenuButton label={`More for ${asset.title}`} />
        <DropdownMenuContent align="end" className="w-56">
          <TitleMenuItems asset={asset} actions={titleActions} ready={ready} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** End-of-row tile: upload another title of this type. */
export function AddPoster({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        POSTER_SIZE,
        "rounded-lg border border-dashed border-border flex flex-col items-center justify-center gap-2",
        "text-muted-foreground hover:text-foreground hover:border-foreground/40 transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground",
      )}
    >
      <Plus className="h-5 w-5" />
      <span className="text-xs font-medium px-3 text-center">{label}</span>
    </button>
  );
}

export function PosterSkeleton() {
  return <div className={cn(POSTER_SIZE, "rounded-lg bg-muted animate-pulse")} />;
}

/**
 * A title with verticals: one poster for the source (cover of its newest
 * vertical), stacked when it holds several. Opening it lets you pick one.
 */
export function TitleGroupPoster({
  asset,
  projects,
  titleCount = 1,
  onOpen,
  titleActions,
}: {
  asset: Asset;
  projects: ProjectSummary[];
  /** More than one when other titles are joined under this one. */
  titleCount?: number;
  onOpen: () => void;
  titleActions: TitleActions;
}) {
  const cover = projects.find((p) => p.thumbnailUrl) ?? projects[0];
  const joined = titleCount > 1;
  const stacked = projects.length > 1 || joined;
  const name = asset.series || asset.title.replace(/\.(mp4|mov|m4v|mkv|webm)$/i, "");
  return (
    <div className={cn(POSTER_SIZE, "group relative")}>
      {stacked && (
        <>
          <div className="absolute inset-x-3 -top-1.5 h-4 rounded-t-lg bg-muted-foreground/25" aria-hidden />
          <div className="absolute inset-x-1.5 -top-[3px] h-4 rounded-t-lg bg-muted-foreground/40" aria-hidden />
        </>
      )}
      <button
        type="button"
        onClick={onOpen}
        aria-label={
          joined
            ? `${name}: ${titleCount} titles, ${projects.length} cuts`
            : stacked
              ? `${name}: ${projects.length} cuts`
              : `Open ${projects[0]?.title || name}`
        }
        className={cn(
          "absolute inset-0 overflow-hidden rounded-lg bg-muted text-left",
          "ring-offset-2 ring-offset-background transition-transform duration-200 ease-out",
          "hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground",
        )}
      >
        <Cover posterUrl={asset.posterUrl} project={cover} />
        <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/85 via-black/40 to-transparent" />
        {stacked && (
          <span className="absolute top-2 left-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-semibold text-white backdrop-blur-sm">
            {joined ? `${titleCount} titles` : `${projects.length} cuts`}
          </span>
        )}
        <div className="absolute inset-x-0 bottom-0 p-3">
          <p className="text-[13px] font-semibold leading-snug text-white line-clamp-2">
            {stacked ? name : projects[0]?.title || "Untitled cut"}
          </p>
          <p className="mt-0.5 text-[11px] text-white/70 truncate">
            {joined
              ? `${projects.length} ${projects.length === 1 ? "cut" : "cuts"}`
              : stacked
              ? asset.series
                ? asset.title
                : `${projects.reduce((n, p) => n + p.segmentCount, 0)} clips`
              : `${name} · ${projects[0]?.segmentCount ?? 0} ${projects[0]?.segmentCount === 1 ? "clip" : "clips"}`}
          </p>
        </div>
      </button>
      <DropdownMenu>
        <MenuButton label={`More for ${asset.title}`} />
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem onSelect={onOpen}>{joined ? "Show titles" : stacked ? "Show cuts" : "Open"}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <TitleMenuItems asset={asset} actions={titleActions} ready />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
