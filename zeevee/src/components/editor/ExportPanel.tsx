import { YouTubePublishButton } from "./YouTubePublishDialog";
import { IntroClipControl } from "./IntroClipControl";
import { firstSegmentIdOf, introForSegment } from "@/lib/introClip";
import {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  Children,
  Fragment,
  type ReactNode,
} from "react";
import { useSelector, useDispatch } from "react-redux";
import type { RootState } from "@/store/store";
import { saveProject } from "@/store/syncMiddleware";
import {
  setLastSegmentRenders,
  setSegments,
  setSegmentMetadata,
  setProjectThumbnailUrl,
  markSynced,
  updateSegmentTitle,
  setCaptionExportChoice,
} from "@/store/editorSlice";
import { captionFilesWanted, type CaptionDelivery } from "@/remotion/captionPlacement";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  startRender,
  getRenderStatus,
  cancelRender,
  getProject,
  getProjectJobStatus,
  generateExportMetadata,
  pollExportMetadataStatus,
  startExportPackage,
  pollExportPackage,
  getSceneVideoDownload,
  getAsset,
  updateAsset,
  chooseThumbnail,
  type GenerateExportMetadataResponse,
  type SegmentDownload,
} from "@/services/api";
import {
  Download,
  FolderDown,
  Loader2,
  CheckCircle2,
  XCircle,
  Save,
  RefreshCw,
  Sparkles,
  Pencil,
} from "lucide-react";
import { cn, formatSegmentLabel } from "@/lib/utils";
import {
  computeSegmentRenderFingerprint,
  isSegmentRenderStale,
  RENDER_PIPELINE_VERSION,
  type SegmentRenderCache,
} from "@/lib/segmentRenderFingerprint";
import {
  isSegmentMetadataStale,
  filterIabTagsForFields,
  type AeoOptions,
  type AeoPlatform,
  type SegmentMetadataCache,
} from "@/lib/segmentMetadataFingerprint";
import {
  computeShowInfoHash,
  formatEpisodeLabel,
  normalizeShowInfo,
  type ShowInfo,
} from "@/lib/showInfo";
import {
  IAB_FORM_FACTOR_IDS,
  IAB_GENRE_IDS,
  IAB_TOPIC_IDS,
} from "@/lib/iabContentTaxonomy";
import {
  buildExportMetadataDocument,
  downloadExportMetadataJson,
  normalizeContentAdvisory,
} from "@/lib/exportMetadataJson";

interface ExportPanelProps {
  projectId: string;
  onDone?: () => void;
}

type RenderStatus = "idle" | "starting" | "rendering" | "completed" | "failed";
type VideoFormat = "mp4-h264" | "mp4-h265" | "mov" | "webm";
type DescriptionLength = "short" | "two_sentences" | "paragraph";

const DESCRIPTION_LENGTH_OPTIONS: {
  value: DescriptionLength;
  label: string;
}[] = [
  { value: "short", label: "Short" },
  { value: "two_sentences", label: "Two Sentences" },
  { value: "paragraph", label: "Paragraph" },
];

/** Search, targeting & AEO switches (IAB and content advisory live apart). */
interface AeoFlags {
  seriesEpisode: boolean;
  characters: boolean;
  cast: boolean;
  locations: boolean;
  searchTitle: boolean;
  entityDescription: boolean;
  fanAliases: boolean;
  questions: boolean;
  transcript: boolean;
  keyQuotes: boolean;
  captions: boolean;
  schemaOrg: boolean;
  videoSitemap: boolean;
  contentRating: boolean;
}


const DEFAULT_AEO_FLAGS: AeoFlags = {
  seriesEpisode: true,
  characters: true,
  cast: true,
  locations: true,
  searchTitle: true,
  entityDescription: true,
  fanAliases: true,
  questions: true,
  transcript: true,
  keyQuotes: true,
  captions: true,
  schemaOrg: true,
  videoSitemap: true,
  contentRating: true,
};

const AEO_OPTION_GROUPS: Array<{
  title: string;
  items: Array<{ key: keyof AeoFlags; label: string }>;
}> = [
  {
    title: "Entities",
    items: [
      { key: "seriesEpisode", label: "Series & Episode" },
      { key: "characters", label: "Characters" },
      { key: "cast", label: "Cast" },
      { key: "locations", label: "Locations" },
    ],
  },
  {
    title: "Search copy",
    items: [
      { key: "searchTitle", label: "Search Title" },
      { key: "entityDescription", label: "Entity-First Description" },
      { key: "fanAliases", label: "Fan Aliases" },
      { key: "questions", label: "Questions Answered" },
    ],
  },
  {
    title: "Text layer",
    items: [
      { key: "transcript", label: "Transcript" },
      { key: "keyQuotes", label: "Key Quotes" },
      { key: "captions", label: "Captions (SRT / VTT)" },
    ],
  },
  {
    title: "Structured data",
    items: [
      { key: "schemaOrg", label: "Schema.org JSON-LD" },
      { key: "videoSitemap", label: "Video Sitemap Entry" },
    ],
  },
];

const PLATFORM_LABELS: Record<AeoPlatform, string> = {
  youtube: "YouTube",
  tiktok: "TikTok",
  instagram_reels: "Instagram Reels",
  youtube_shorts: "YouTube Shorts",
};
const PLATFORM_ORDER: AeoPlatform[] = [
  "youtube",
  "tiktok",
  "instagram_reels",
  "youtube_shorts",
];

/** Scenes : Metadata : Configuration (Configuration was 1fr, now 0.75fr). */
const DEFAULT_EXPORT_COLUMN_FLEX = [2, 1.75, 0.75] as const;
const MIN_EXPORT_COLUMN_FLEX = 0.4;

function formatSceneDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function ExportPanel({ projectId, onDone }: ExportPanelProps) {
  const dispatch = useDispatch();
  const segments = useSelector((state: RootState) => state.editor.segments);
  const studioCaptionSettings = useSelector(
    (state: RootState) => state.editor.captionSettings,
  );
  // How captions go out (burned in, as files, or both) and where they sit are saved with the
  // cut's caption settings, so Studio, the export and "Publish to YouTube" all agree
  const captionSettings = studioCaptionSettings;
  const captionDelivery: CaptionDelivery = studioCaptionSettings.delivery ?? "burned";
  const captionPlacement = studioCaptionSettings.placement ?? "studio";
  const setCaptionDelivery = useCallback(
    (v: CaptionDelivery) => dispatch(setCaptionExportChoice({ delivery: v })),
    [dispatch],
  );
  const captionFiles = captionFilesWanted(studioCaptionSettings);
  const globalFraming = useSelector(
    (state: RootState) => state.editor.globalFraming,
  );
  const transcriptionVersion = useSelector(
    (state: RootState) => state.editor.transcriptionVersion,
  );
  const introClip = useSelector((state: RootState) => state.editor.introClip);
  const introFirstSegmentId = useMemo(() => firstSegmentIdOf(segments), [segments]);
  const lastSegmentRenders = useSelector(
    (state: RootState) => state.editor.lastSegmentRenders,
  );
  const segmentMetadata = useSelector(
    (state: RootState) => state.editor.segmentMetadata,
  );
  const projectTitle = useSelector(
    (state: RootState) => state.editor.projectTitle,
  );
  const projectThumbnailUrl = useSelector(
    (state: RootState) => state.editor.projectThumbnailUrl,
  );
  const generationMetadata = useSelector(
    (state: RootState) => state.editor.generationMetadata,
  );
  const localVersion = useSelector(
    (state: RootState) => state.editor.localVersion,
  );
  const syncedVersion = useSelector(
    (state: RootState) => state.editor.syncedVersion,
  );

  const [status, setStatus] = useState<RenderStatus>("idle");
  // Read by async callbacks that must not act on a stale status.
  const statusRef = useRef(status);
  statusRef.current = status;
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState(0);
  const [jobId, setJobId] = useState<string | null>(null);
  // Set when the backend renders with a newer pipeline than this tab knows;
  // every freshness check here would be wrong until the page reloads.
  const [clientOutdated, setClientOutdated] = useState(false);
  const [segmentDownloads, setSegmentDownloads] = useState<SegmentDownload[]>(
    [],
  );
  const [completedCount, setCompletedCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [selectedSegmentIds, setSelectedSegmentIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [renderingSegmentCount, setRenderingSegmentCount] = useState(0);

  const [metadataLoading, setMetadataLoading] = useState(false);
  const [metadataError, setMetadataError] = useState<string | null>(null);
  const [metadataSegmentErrors, setMetadataSegmentErrors] = useState<
    Map<string, string>
  >(() => new Map());
  const [metadataSegmentWarnings, setMetadataSegmentWarnings] = useState<
    Map<string, string>
  >(() => new Map());
  const metadataInFlightRef = useRef(false);
  const [metadataResumeChecked, setMetadataResumeChecked] = useState(false);
  const segmentMetadataRef = useRef(segmentMetadata);
  segmentMetadataRef.current = segmentMetadata;
  const lastPackageDownloadJobRef = useRef<string | null>(null);
  const packageAbortRef = useRef<AbortController | null>(null);
  const [packageStatus, setPackageStatus] = useState<
    "idle" | "bundling" | "ready" | "failed"
  >("idle");
  const [packageSelectionKey, setPackageSelectionKey] = useState<string | null>(null);
  const [packageProgress, setPackageProgress] =
    useState<{ label: string; completed: number; total: number } | null>(null);
  const [packageError, setPackageError] = useState<string | null>(null);
  const [packageDownloadUrl, setPackageDownloadUrl] = useState<string | null>(
    null,
  );
  const [packageFilename, setPackageFilename] = useState<string | null>(null);

  // The IQ agent owns the cut while it runs and writes its own metadata as it
  // wraps up, so everything on this panel stands down until it lets go. The
  // server enforces this too; this is what stops the UI asking in the first
  // place, and what tells the user why the buttons are dead.
  const [agentStage, setAgentStage] = useState<string | null>(null);
  const agentRunning = agentStage !== null;

  const [metadataEnabled, setMetadataEnabled] = useState(true);
  const [includeTitles, setIncludeTitles] = useState(true);
  const [includeDescriptions, setIncludeDescriptions] = useState(true);
  const [descriptionLengths, setDescriptionLengths] = useState<
    Set<DescriptionLength>
  >(() => new Set(["short"]));
  const [includeThumbnails, setIncludeThumbnails] = useState(true);
  const [descriptiveTab, setDescriptiveTab] = useState(true);
  const [contentAdvisory, setContentAdvisory] = useState(true);
  const [mood, setMood] = useState(true);
  const [theme, setTheme] = useState(true);
  const [tone, setTone] = useState(true);

  const [videoFormat, setVideoFormat] = useState<VideoFormat>("mp4-h264");

  const [exportColumnFlex, setExportColumnFlex] = useState<number[]>(() => [
    ...DEFAULT_EXPORT_COLUMN_FLEX,
  ]);
  const exportColumnsRef = useRef<HTMLDivElement>(null);
  const exportColumnFlexRef = useRef(exportColumnFlex);
  exportColumnFlexRef.current = exportColumnFlex;

  const handleExportColumnResizeStart = useCallback((dividerIndex: number) => {
    return (event: React.MouseEvent) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidths = [...exportColumnFlexRef.current];
      const containerWidth =
        exportColumnsRef.current?.getBoundingClientRect().width ?? 1;
      const totalFlex = startWidths.reduce((sum, width) => sum + width, 0);

      const onMouseMove = (moveEvent: MouseEvent) => {
        const deltaPx = moveEvent.clientX - startX;
        const deltaFlex = (deltaPx / containerWidth) * totalFlex;

        let left = startWidths[dividerIndex] + deltaFlex;
        let right = startWidths[dividerIndex + 1] - deltaFlex;

        if (left < MIN_EXPORT_COLUMN_FLEX) {
          right -= MIN_EXPORT_COLUMN_FLEX - left;
          left = MIN_EXPORT_COLUMN_FLEX;
        }
        if (right < MIN_EXPORT_COLUMN_FLEX) {
          left -= MIN_EXPORT_COLUMN_FLEX - right;
          right = MIN_EXPORT_COLUMN_FLEX;
        }

        const next = [...startWidths];
        next[dividerIndex] = left;
        next[dividerIndex + 1] = right;
        setExportColumnFlex(next);
      };

      const onMouseUp = () => {
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };

      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    };
  }, []);

  const [adsEnabled, setAdsEnabled] = useState(true);
  const [adLoad, setAdLoad] = useState(8);
  const [adPre, setAdPre] = useState(true);
  const [adMid, setAdMid] = useState(false);
  const [adPost, setAdPost] = useState(false);
  const [iabFormFactor, setIabFormFactor] = useState(true);
  const [iabGenres, setIabGenres] = useState(true);
  const [iabTopics, setIabTopics] = useState(true);
  const includeIab = iabTopics || iabFormFactor || iabGenres;

  const [aeoEnabled, setAeoEnabled] = useState(true);
  const [aeoFlags, setAeoFlags] = useState<AeoFlags>(DEFAULT_AEO_FLAGS);
  const setAeoFlag = useCallback(
    (key: keyof AeoFlags, value: boolean) =>
      setAeoFlags((prev) => ({ ...prev, [key]: value })),
    [],
  );
  const [aeoPlatforms, setAeoPlatforms] = useState<Set<AeoPlatform>>(
    () => new Set<AeoPlatform>(["youtube", "tiktok"]),
  );
  const toggleAeoPlatform = useCallback((platform: AeoPlatform) => {
    setAeoPlatforms((prev) => {
      const next = new Set(prev);
      if (next.has(platform)) next.delete(platform);
      else next.add(platform);
      return next;
    });
  }, []);

  // Producer-entered show info, stored on the asset. `null` while loading:
  // AEO options wait for it, because its hash decides AEO staleness.
  const assetId = useSelector((state: RootState) => state.editor.assetId);
  const editorCaptions = useSelector(
    (state: RootState) => state.editor.captions,
  );
  const [showInfo, setShowInfo] = useState<ShowInfo | null>(null);
  const [showInfoDraft, setShowInfoDraft] = useState<ShowInfo>({});
  const [showInfoSaving, setShowInfoSaving] = useState(false);
  const [showInfoError, setShowInfoError] = useState<string | null>(null);
  useEffect(() => {
    if (!assetId) {
      setShowInfo({});
      return;
    }
    let cancelled = false;
    getAsset(assetId)
      .then((asset: { showInfo?: unknown } | null) => {
        if (cancelled) return;
        const info = normalizeShowInfo(asset?.showInfo);
        setShowInfo(info);
        setShowInfoDraft(info);
      })
      .catch(() => {
        if (cancelled) return;
        setShowInfo({});
      });
    return () => {
      cancelled = true;
    };
  }, [assetId]);
  const showInfoDirty =
    computeShowInfoHash(showInfoDraft) !== computeShowInfoHash(showInfo ?? {});
  const saveShowInfo = useCallback(async () => {
    if (!assetId) return;
    const info = normalizeShowInfo(showInfoDraft);
    setShowInfoSaving(true);
    setShowInfoError(null);
    try {
      await updateAsset(assetId, { showInfo: info });
      setShowInfo(info);
      setShowInfoDraft(info);
      // New show info makes AEO stale; clear a past error so it regenerates.
      setMetadataError(null);
    } catch {
      setShowInfoError("Couldn't save show info. Try again.");
    } finally {
      setShowInfoSaving(false);
    }
  }, [assetId, showInfoDraft]);

  const aeoOptions = useMemo((): AeoOptions | undefined => {
    if (!aeoEnabled || showInfo === null) return undefined;
    const platforms = PLATFORM_ORDER.filter((p) => aeoPlatforms.has(p));
    return {
      characters: aeoFlags.characters,
      cast: aeoFlags.cast,
      locations: aeoFlags.locations,
      searchTitle: aeoFlags.searchTitle,
      entityDescription: aeoFlags.entityDescription,
      fanAliases: aeoFlags.fanAliases,
      questions: aeoFlags.questions,
      keyQuotes: aeoFlags.keyQuotes,
      contentRating: aeoFlags.contentRating,
      platforms: platforms.length ? platforms : undefined,
      showInfoHash: computeShowInfoHash(showInfo),
    };
  }, [aeoEnabled, showInfo, aeoFlags, aeoPlatforms]);

  const cachedRenderMap = useMemo(() => {
    const map = new Map<string, SegmentRenderCache>();
    if (lastSegmentRenders) {
      for (const render of lastSegmentRenders) {
        map.set(render.segmentId, render);
      }
    }
    return map;
  }, [lastSegmentRenders]);

  const cachedMetadataMap = useMemo(() => {
    const map = new Map<string, SegmentMetadataCache>();
    if (segmentMetadata) {
      for (const meta of segmentMetadata) {
        map.set(meta.segmentId, meta);
      }
    }
    return map;
  }, [segmentMetadata]);

  const metadataOptions = useMemo(
    () => ({
      includeTitles,
      includeDescriptions,
      descriptionLengths: Array.from(descriptionLengths),
      // Content advisory sits under Audience targeting now, but is still
      // generated with the descriptive tags.
      descriptiveTags:
        descriptiveTab || (aeoEnabled && contentAdvisory)
          ? {
              contentAdvisory: aeoEnabled && contentAdvisory,
              mood: descriptiveTab && mood,
              theme: descriptiveTab && theme,
              tone: descriptiveTab && tone,
            }
          : undefined,
      includeIab: aeoEnabled && includeIab,
      iabFields:
        aeoEnabled && includeIab
          ? {
              formFactor: iabFormFactor,
              genres: iabGenres,
              topics: iabTopics,
            }
          : undefined,
      includeThumbnails,
      aeo: aeoOptions,
    }),
    [
      aeoEnabled,
      aeoOptions,
      iabTopics,
      includeTitles,
      includeDescriptions,
      descriptionLengths,
      descriptiveTab,
      contentAdvisory,
      mood,
      theme,
      tone,
      includeIab,
      iabFormFactor,
      iabGenres,
      includeThumbnails,
    ],
  );

  const staleMetadataSegmentIds = useMemo(() => {
    if (!metadataEnabled) return [];
    return segments
      .filter((seg) => selectedSegmentIds.has(seg.id))
      .filter((seg) => {
        return isSegmentMetadataStale(
          cachedMetadataMap.get(seg.id),
          seg.startTime,
          seg.endTime,
          metadataOptions,
        );
      })
      .map((s) => s.id);
  }, [
    segments,
    selectedSegmentIds,
    cachedMetadataMap,
    metadataEnabled,
    metadataOptions,
  ]);

  const staleMetadataKey = staleMetadataSegmentIds.join(",");

  const applyMetadataResult = useCallback(
    (result: GenerateExportMetadataResponse) => {
      const merged = new Map(
        (segmentMetadataRef.current || []).map((m) => [m.segmentId, m]),
      );
      for (const seg of result.segments) {
        merged.set(seg.segmentId, seg);
      }
      dispatch(setSegmentMetadata(Array.from(merged.values())));

      if (result.projectThumbnailUrl) {
        dispatch(setProjectThumbnailUrl(result.projectThumbnailUrl));
      }

      if (result.errors?.length) {
        setMetadataSegmentErrors(
          new Map(result.errors.map((e) => [e.segmentId, e.error])),
        );
        setMetadataError(
          `${result.errors.length} scene(s) failed metadata generation.`,
        );
      } else {
        setMetadataSegmentErrors(new Map());
        setMetadataError(null);
      }

      if (result.warnings?.length) {
        setMetadataSegmentWarnings(
          new Map(result.warnings.map((w) => [w.segmentId, w.message])),
        );
      } else {
        setMetadataSegmentWarnings(new Map());
      }
    },
    [dispatch],
  );

  /**
   * Pull the cut and its metadata back from the server.
   *
   * Used after an agent run ends: the agent rewrote segments, metadata and the
   * cover thumbnail server-side, and this panel is holding whatever was true
   * when it mounted. `setSegments` does not mark the editor dirty, so this
   * cannot push the agent's own work back at it as a stale local edit.
   */
  const refreshProjectFromServer = useCallback(async () => {
    try {
      const project = await getProject(projectId);
      if (Array.isArray(project.segments)) {
        dispatch(setSegments(project.segments));
      }
      if (Array.isArray(project.segmentMetadata)) {
        dispatch(setSegmentMetadata(project.segmentMetadata));
      }
      if (project.thumbnailUrl) {
        dispatch(setProjectThumbnailUrl(project.thumbnailUrl));
      }
      setMetadataError(null);
      setMetadataSegmentErrors(new Map());
    } catch {
      // Non-fatal: the panel keeps whatever it already had.
    }
  }, [projectId, dispatch]);

  const buildMetadataDocument = useCallback((includedSegmentIds = selectedSegmentIds) => {
    const metaMap = new Map<string, SegmentMetadataCache>();
    for (const m of segmentMetadataRef.current || []) {
      metaMap.set(m.segmentId, m);
    }
    return buildExportMetadataDocument({
      projectId,
      projectTitle: projectTitle || "Untitled",
      projectThumbnailUrl,
      segments,
      selectedSegmentIds: includedSegmentIds,
      metadataBySegmentId: metaMap,
      options: metadataOptions,
      showInfo:
        aeoEnabled && aeoFlags.seriesEpisode && showInfo ? showInfo : undefined,
    });
  }, [
    aeoEnabled,
    aeoFlags.seriesEpisode,
    showInfo,
    projectId,
    projectTitle,
    projectThumbnailUrl,
    segments,
    selectedSegmentIds,
    metadataOptions,
  ]);

  const handleDownloadMetadataJson = useCallback(() => {
    downloadExportMetadataJson(buildMetadataDocument());
  }, [buildMetadataDocument]);

  const runPackageDownload = useCallback(
    async (downloads?: SegmentDownload[]) => {
      packageAbortRef.current?.abort();
      const controller = new AbortController();
      packageAbortRef.current = controller;

      setPackageStatus("bundling");
      setPackageError(null);
      setPackageDownloadUrl(null);
      setPackageFilename(null);
      setPackageProgress({
        completed: 0,
        total: 1,
        label: "Preparing download folder…",
      });

      try {
        const includedSegmentIds = downloads
          ? downloads.filter((item) => item.status === "completed").map((item) => item.segmentId)
          : Array.from(selectedSegmentIds);
        setPackageSelectionKey(`${[...includedSegmentIds].sort().join("\0")}|${captionFiles ? "files" : ""}`);
        if (!downloads && includedSegmentIds.some((id) => {
          const segment = segments.find((item) => item.id === id);
          const cached = cachedRenderMap.get(id);
          return !segment || !cached?.url || isSegmentRenderStale(
            cached,
            computeSegmentRenderFingerprint(
              segment,
              captionSettings,
              globalFraming,
              transcriptionVersion,
              introForSegment(introClip, segment.id, introFirstSegmentId),
            ),
          );
        })) {
          throw new Error("Re-export the selected scenes before preparing a folder.");
        }
        const started = await startExportPackage(projectId, {
          segmentIds: includedSegmentIds,
          includeThumbnails: metadataEnabled && includeThumbnails,
          includePoster: metadataEnabled && includeThumbnails,
          projectTitle: projectTitle || "Untitled",
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          metadataDocument: metadataEnabled
            ? buildMetadataDocument(new Set(includedSegmentIds))
            : null,
          captionFiles,
          aeoFiles:
            metadataEnabled && aeoEnabled
              ? {
                  transcript: aeoFlags.transcript,
                  captions: aeoFlags.captions,
                  schemaOrg: aeoFlags.schemaOrg,
                  videoSitemap: aeoFlags.videoSitemap,
                }
              : undefined,
        });
        if (controller.signal.aborted) return;
        if (started.status === "completed" && started.downloadUrl) {
          setPackageDownloadUrl(started.downloadUrl);
          setPackageFilename(started.filename || null);
          setPackageStatus("ready");
          return;
        }
        if (started.status === "failed") {
          throw new Error(started.error || "Failed to prepare download folder");
        }

        const result = await pollExportPackage(projectId, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (result.status !== "completed" || !result.downloadUrl) {
          throw new Error(result.error || "Download folder is not ready");
        }
        setPackageDownloadUrl(result.downloadUrl);
        setPackageFilename(result.filename || null);
        setPackageStatus("ready");
        if (result.warnings?.length) {
          console.warn("Export package warnings:", result.warnings);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const message =
          err instanceof Error ? err.message : "Failed to prepare download";
        setPackageStatus("failed");
        setPackageError(message);
      }
    },
    [
      projectId,
      captionFiles,
      introClip,
      introFirstSegmentId,
      projectTitle,
      selectedSegmentIds,
      segments,
      cachedRenderMap,
      captionSettings,
      globalFraming,
      transcriptionVersion,
      metadataEnabled,
      includeThumbnails,
      buildMetadataDocument,
      aeoEnabled,
      aeoFlags,
    ],
  );

  const runMetadataGeneration = useCallback(
    async (segmentIds: string[]) => {
      if (segmentIds.length === 0 || metadataInFlightRef.current) return;

      metadataInFlightRef.current = true;
      setMetadataLoading(true);
      setMetadataError(null);

      try {
        const result = await generateExportMetadata(projectId, {
          segmentIds,
          options: metadataOptions,
        });
        applyMetadataResult(result);
      } catch (err: unknown) {
        const apiError = err as {
          response?: {
            status?: number;
            data?: { error?: string; code?: string; agentStage?: string };
          };
        };
        // An agent run started while this panel was open — in another tab, or
        // between our last poll and this request. Fall into the same waiting
        // state the poll would have put us in rather than showing a failure.
        if (
          apiError.response?.status === 409 &&
          apiError.response.data?.code === "agent_run_active"
        ) {
          setAgentStage(apiError.response.data.agentStage || "thinking");
          return;
        }
        setMetadataError(
          apiError.response?.data?.error || "Failed to generate metadata",
        );
      } finally {
        metadataInFlightRef.current = false;
        setMetadataLoading(false);
      }
    },
    [projectId, metadataOptions, applyMetadataResult],
  );

  const isProcessing = status === "starting" || status === "rendering";
  const retryingCount = segmentDownloads.filter((item) => item.retrying).length;
  const hasAnySelection = selectedSegmentIds.size > 0;
  const someRendered = segments.some((s) => {
    const cached = cachedRenderMap.get(s.id);
    if (!cached?.url) return false;
    const hash = computeSegmentRenderFingerprint(
              s,
              captionSettings,
              globalFraming,
              transcriptionVersion,
              introForSegment(introClip, s.id, introFirstSegmentId),
            );
    return !isSegmentRenderStale(cached, hash);
  });
  const selectedSegments = segments.filter((segment) => selectedSegmentIds.has(segment.id));
  const selectedEditedCount = selectedSegments.filter((segment) => {
    const cached = cachedRenderMap.get(segment.id);
    return !!cached?.url && isSegmentRenderStale(
      cached,
      computeSegmentRenderFingerprint(
              segment,
              captionSettings,
              globalFraming,
              transcriptionVersion,
              introForSegment(introClip, segment.id, introFirstSegmentId),
            ),
    );
  }).length;
  const selectedUnrenderedCount = selectedSegments.filter(
    (segment) => !cachedRenderMap.get(segment.id)?.url,
  ).length;
  const selectedNeedingRenderCount = selectedEditedCount + selectedUnrenderedCount;
  const allSelectedRenderedAndFresh =
    hasAnySelection && selectedSegments.length === selectedSegmentIds.size &&
    selectedNeedingRenderCount === 0;
  const currentSelectionKey = `${[...selectedSegmentIds].sort().join("\0")}|${captionFiles ? "files" : ""}`;
  const folderMatchesSelection = packageSelectionKey === currentSelectionKey;

  // Initialize selection when project changes (not on segment updates)
  useEffect(() => {
    setSelectedSegmentIds(new Set(segments.map((s) => s.id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // Resume active render + export-metadata jobs on mount
  useEffect(() => {
    let cancelled = false;
    setMetadataResumeChecked(false);

    (async () => {
      try {
        const jobStatus = await getProjectJobStatus(projectId);
        if (cancelled) return;
        if (
          jobStatus.renderPipelineVersion != null &&
          jobStatus.renderPipelineVersion !== RENDER_PIPELINE_VERSION
        ) {
          setClientOutdated(true);
        }

        // Only resume into an idle panel: if the user already started an
        // export, that start (or its 409 attach) is the current truth.
        if (jobStatus.activeRenderJobId && statusRef.current === "idle") {
          setJobId(jobStatus.activeRenderJobId);
          setStatus("rendering");
        }

        if (jobStatus.agentRun) {
          // Nothing else on this panel should run until the agent lets go.
          setAgentStage(jobStatus.agentRun.stage);
          return;
        }

        const metaJob = jobStatus.exportMetadataJob;
        if (
          metaJob &&
          (metaJob.status === "pending" || metaJob.status === "generating")
        ) {
          metadataInFlightRef.current = true;
          setMetadataLoading(true);
          try {
            const result = await pollExportMetadataStatus(projectId);
            if (!cancelled) applyMetadataResult(result);
          } catch (err: unknown) {
            if (!cancelled) {
              const apiError = err as {
                response?: { data?: { error?: string } };
              };
              setMetadataError(
                apiError.response?.data?.error ||
                  "Failed to resume metadata generation",
              );
            }
          } finally {
            if (!cancelled) {
              metadataInFlightRef.current = false;
              setMetadataLoading(false);
            }
          }
        }
      } catch {
        // Non-fatal
      } finally {
        if (!cancelled) setMetadataResumeChecked(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [projectId, applyMetadataResult]);

  // Watch a live agent run to its end, then take on what it produced.
  //
  // Only armed while `agentStage` is set, so the common case — no agent — costs
  // nothing. Segments and metadata are both rewritten server-side during a run,
  // so the panel reloads rather than trying to reconcile.
  useEffect(() => {
    if (!agentRunning) return;

    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout>;

    const poll = async () => {
      try {
        const jobStatus = await getProjectJobStatus(projectId);
        if (cancelled) return;

        if (jobStatus.agentRun) {
          setAgentStage(jobStatus.agentRun.stage);
        } else {
          await refreshProjectFromServer();
          if (cancelled) return;
          // Last, so the auto-generate effect below sees fresh metadata on the
          // same render it stops being blocked. Anything the agent could not
          // finish is still stale, and gets picked up from there.
          setAgentStage(null);
          return;
        }
      } catch {
        // A failed poll is not evidence the run ended; keep waiting.
      }
      if (!cancelled) timeoutId = setTimeout(poll, 4000);
    };

    timeoutId = setTimeout(poll, 2000);

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
  }, [agentRunning, projectId, refreshProjectFromServer]);

  // Auto-generate stale metadata when the panel opens or options/selection change
  // Skip auto-retry if there's an active error (user can manually retry)
  useEffect(() => {
    if (!metadataResumeChecked || !metadataEnabled) return;
    // Bounds are still moving and the agent writes this metadata itself.
    if (agentRunning) return;
    if (staleMetadataSegmentIds.length === 0) return;
    if (metadataInFlightRef.current || metadataLoading) return;
    if (metadataError) return; // Don't auto-retry on error — avoid API hammering
    runMetadataGeneration(staleMetadataSegmentIds);
  }, [
    metadataResumeChecked,
    metadataEnabled,
    agentRunning,
    staleMetadataKey,
    metadataLoading,
    metadataError,
    runMetadataGeneration,
    staleMetadataSegmentIds,
  ]);

  // Bring back the download whenever every selected scene is rendered and
  // current — including after closing and reopening the page. The server
  // returns an existing matching package instantly and only builds a new one
  // when the renders or metadata actually changed.
  const autoPackageKeyRef = useRef<string | null>(null);
  const selectedRenderKey = selectedSegments
    .map((segment) => `${segment.id}:${cachedRenderMap.get(segment.id)?.contentHash ?? ""}`)
    .sort()
    .join("|");
  useEffect(() => {
    if (!metadataResumeChecked || agentRunning || isProcessing) return;
    if (!allSelectedRenderedAndFresh) return;
    if (metadataEnabled && (metadataLoading || staleMetadataSegmentIds.length > 0)) return;
    if (packageStatus === "bundling") return;
    if (packageStatus === "ready" && folderMatchesSelection) return;
    if (autoPackageKeyRef.current === selectedRenderKey) return;
    autoPackageKeyRef.current = selectedRenderKey;
    void runPackageDownload();
  }, [
    metadataResumeChecked,
    agentRunning,
    isProcessing,
    allSelectedRenderedAndFresh,
    metadataEnabled,
    metadataLoading,
    staleMetadataSegmentIds.length,
    packageStatus,
    folderMatchesSelection,
    selectedRenderKey,
    runPackageDownload,
  ]);

  // Polls one job to completion. Keyed on the job alone: editor state is read
  // through a ref so edits don't restart the loop, and `cancelled` stops a
  // superseded loop even mid-request, so a finished older job can never flip
  // the panel out of "rendering" while a newer one is still running.
  const pollContextRef = useRef({
    lastSegmentRenders,
    segments,
    selectedSegmentIds,
    captionSettings,
    globalFraming,
    transcriptionVersion,
    runPackageDownload,
  });
  pollContextRef.current = {
    lastSegmentRenders,
    segments,
    selectedSegmentIds,
    captionSettings,
    globalFraming,
    transcriptionVersion,
    runPackageDownload,
  };
  const pollingJobId = status === "rendering" ? jobId : null;

  useEffect(() => {
    if (!pollingJobId) return;
    const jobId = pollingJobId;

    let cancelled = false;
    let pollCount = 0;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const scheduleNext = () => {
      if (cancelled) return;
      pollCount++;
      const nextDelay = Math.min(2000 * Math.pow(1.5, pollCount), 10000);
      timeoutId = setTimeout(poll, nextDelay);
    };

    const poll = async () => {
      try {
        const result = await getRenderStatus(jobId);
        if (cancelled) return;
        const {
          lastSegmentRenders,
          segments,
          selectedSegmentIds,
          captionSettings,
          globalFraming,
          transcriptionVersion,
          runPackageDownload,
        } = pollContextRef.current;
        setProgress(result.progress);
        setCompletedCount(result.completedCount || 0);

        if (result.segmentDownloads) {
          setSegmentDownloads(result.segmentDownloads);
        }

        if (result.status === "completed" || result.status === "failed") {
          // Keep every finished scene, even when others failed, so the next
          // export only renders what's missing.
          if (result.segmentDownloads) {
            const newRenders = result.segmentDownloads
              .filter((s) => s.status === "completed" && s.downloadUrl)
              .map((s) => {
                return {
                  segmentId: s.segmentId,
                  title: s.title,
                  url: s.downloadUrl!,
                  contentHash: s.contentHash,
                };
              });

            const mergedMap = new Map(
              (lastSegmentRenders || []).map((r) => [r.segmentId, r]),
            );
            for (const render of newRenders) {
              mergedMap.set(render.segmentId, render);
            }

            dispatch(setLastSegmentRenders(Array.from(mergedMap.values())));
          }
        }

        if (result.status === "completed") {
          setStatus("completed");
          const completedDownloads = (result.segmentDownloads || []).filter(
            (item) => item.status === "completed",
          );
          const renderMatchesCurrentSettings =
            completedDownloads.length === selectedSegmentIds.size &&
            completedDownloads.length > 0 &&
            completedDownloads.every((item) => {
              const segment = segments.find(
                (candidate) => candidate.id === item.segmentId,
              );
              return !!segment && selectedSegmentIds.has(item.segmentId) &&
                item.contentHash === computeSegmentRenderFingerprint(
              segment,
              captionSettings,
              globalFraming,
              transcriptionVersion,
              introForSegment(introClip, segment.id, introFirstSegmentId),
            );
            });
          if (
            jobId &&
            lastPackageDownloadJobRef.current !== jobId &&
            renderMatchesCurrentSettings
          ) {
            lastPackageDownloadJobRef.current = jobId;
            void runPackageDownload(result.segmentDownloads);
          }
          return;
        } else if (result.status === "failed") {
          setStatus("failed");
          setError(result.error || "Render failed");
          return;
        }

        scheduleNext();
      } catch (err) {
        if (cancelled) return;
        // The job no longer exists (expired away): nothing will ever answer,
        // so stop instead of spinning.
        if ((err as { response?: { status?: number } }).response?.status === 404) {
          setStatus("idle");
          setJobId(null);
          setProgress(0);
          setSegmentDownloads([]);
          return;
        }
        scheduleNext();
      }
    };

    poll();

    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [pollingJobId, dispatch, introClip, introFirstSegmentId]);

  useEffect(() => {
    return () => {
      packageAbortRef.current?.abort();
    };
  }, []);

  const flushProjectForExport = useCallback(async () => {
    if (localVersion <= syncedVersion) return;
    // Queued behind any autosave in flight, so an older copy never lands after it.
    await saveProject(
      { projectId, segments, captionSettings, globalFraming, generationMetadata },
      true,
    );
    dispatch(markSynced(localVersion));
  }, [
    projectId,
    segments,
    captionSettings,
    globalFraming,
    generationMetadata,
    localVersion,
    syncedVersion,
    dispatch,
  ]);

  // The server runs one export per project and answers a second start with the
  // one already running (another tab, or a start this panel lost track of).
  // Follow that job rather than reporting a failure.
  const attachToRunningExport = useCallback((err: unknown): boolean => {
    const response = (
      err as {
        response?: {
          status?: number;
          data?: { code?: string; jobId?: string; segmentCount?: number };
        };
      }
    ).response;
    if (
      response?.status !== 409 ||
      response.data?.code !== "EXPORT_IN_PROGRESS" ||
      !response.data.jobId
    ) {
      return false;
    }
    if (response.data.segmentCount) {
      setRenderingSegmentCount(response.data.segmentCount);
    }
    setJobId(response.data.jobId);
    setStatus("rendering");
    return true;
  }, []);

  const handleStartRender = useCallback(async (force = false) => {
    if (isProcessing) return; // Prevent concurrent renders

    setStatus("starting");
    setProgress(0);
    setError(null);
    setSegmentDownloads([]);
    setCompletedCount(0);
    setRenderingSegmentCount(selectedSegmentIds.size);
    setPackageStatus("idle");
    setPackageError(null);
    setPackageProgress(null);
    setPackageDownloadUrl(null);
    setPackageFilename(null);

    try {
      await flushProjectForExport();
      const result = await startRender(projectId, {
        outputFormat: "mp4",
        quality: "standard",
        segmentIds: Array.from(selectedSegmentIds),
        captionSettings,
        segments: segments.filter((segment) => selectedSegmentIds.has(segment.id)),
        globalFraming,
        force,
      });
      if (
        result.renderPipelineVersion != null &&
        result.renderPipelineVersion !== RENDER_PIPELINE_VERSION
      ) {
        setClientOutdated(true);
      }
      setJobId(result.jobId);
      setStatus("rendering");
    } catch (err: unknown) {
      if (attachToRunningExport(err)) return;
      setStatus("failed");
      const apiError = err as { response?: { data?: { error?: string } } };
      setError(apiError.response?.data?.error || "Failed to start render");
    }
  }, [
    projectId,
    selectedSegmentIds,
    isProcessing,
    flushProjectForExport,
    captionSettings,
    segments,
    globalFraming,
    attachToRunningExport,
  ]);

  const handleRerenderSegment = useCallback(
    async (segmentId: string) => {
      if (isProcessing) return; // Prevent concurrent renders

      setStatus("starting");
      setProgress(0);
      setError(null);
      setSegmentDownloads([]);
      setCompletedCount(0);
      setRenderingSegmentCount(1);
      setPackageStatus("idle");
      setPackageError(null);
      setPackageProgress(null);
      setPackageDownloadUrl(null);
      setPackageFilename(null);

      try {
        await flushProjectForExport();
        const result = await startRender(projectId, {
          outputFormat: "mp4",
          quality: "standard",
          segmentIds: [segmentId],
          captionSettings,
          segments: segments.filter((segment) => segment.id === segmentId),
          globalFraming,
          force: true,
        });
        if (
          result.renderPipelineVersion != null &&
          result.renderPipelineVersion !== RENDER_PIPELINE_VERSION
        ) {
          setClientOutdated(true);
        }
        setJobId(result.jobId);
        setStatus("rendering");
      } catch (err: unknown) {
        if (attachToRunningExport(err)) return;
        setStatus("failed");
        const apiError = err as { response?: { data?: { error?: string } } };
        setError(apiError.response?.data?.error || "Failed to start render");
      }
    },
    [
      projectId,
      isProcessing,
      flushProjectForExport,
      captionSettings,
      segments,
      globalFraming,
      attachToRunningExport,
    ],
  );

  // Browsers ignore `download` on cross-origin S3 links, so the server signs a
  // link named scene_NN_Title.mp4 (NN = project scene number).
  const handleDownload = useCallback(
    async (url: string, segmentId: string, sceneNumber: number, title: string) => {
      const named = await getSceneVideoDownload(projectId, { segmentId, sceneNumber, title })
        .catch(() => null);
      const a = document.createElement("a");
      a.href = named ?? url;
      if (!named) a.target = "_blank";
      a.click();
    },
    [projectId],
  );

  // The user's way out of any export, stuck or not: ends it on the server and
  // frees the project, so the next Export starts fresh.
  const handleCancelExport = useCallback(async () => {
    if (!jobId || cancelling) return;
    setCancelling(true);
    const reset = () => {
      // It may have finished while the cancel was in flight; keep that.
      if (statusRef.current === "completed") return;
      setStatus("idle");
      setProgress(0);
      setJobId(null);
      setSegmentDownloads([]);
      setCompletedCount(0);
      setError(null);
    };
    try {
      await cancelRender(jobId);
      reset();
    } catch (err) {
      // Already gone on the server: that's the outcome the user asked for.
      if ((err as { response?: { status?: number } }).response?.status === 404) {
        reset();
      } else {
        setError("Couldn't cancel the export. Check your connection and try again.");
      }
    } finally {
      setCancelling(false);
    }
  }, [jobId, cancelling]);

  const handleDone = useCallback(() => {
    packageAbortRef.current?.abort();
    setStatus("idle");
    setProgress(0);
    setJobId(null);
    setSegmentDownloads([]);
    setCompletedCount(0);
    setError(null);
    setPackageStatus("idle");
    setPackageError(null);
    setPackageProgress(null);
    setPackageDownloadUrl(null);
    setPackageFilename(null);
    onDone?.();
  }, [onDone]);

  const toggleSegment = useCallback(
    (segmentId: string) => {
      if (isProcessing) return;
      setSelectedSegmentIds((prev) => {
        const next = new Set(prev);
        if (next.has(segmentId)) {
          next.delete(segmentId);
        } else {
          next.add(segmentId);
        }
        return next;
      });
    },
    [isProcessing],
  );

  const selectAll = useCallback(() => {
    setSelectedSegmentIds(new Set(segments.map((s) => s.id)));
  }, [segments]);

  const selectNone = useCallback(() => {
    setSelectedSegmentIds(new Set());
  }, []);

  const toggleDescriptionLength = useCallback((length: DescriptionLength) => {
    setDescriptionLengths((prev) => {
      const next = new Set(prev);
      if (next.has(length)) {
        if (next.size > 1) next.delete(length);
      } else {
        next.add(length);
      }
      return next;
    });
  }, []);

  const segmentRows = useMemo(() => {
    return segments.map((seg, index) => {
      const download = segmentDownloads.find((d) => d.segmentId === seg.id);
      const cached = cachedRenderMap.get(seg.id);
      const isSelected = selectedSegmentIds.has(seg.id);
      const contentHash = computeSegmentRenderFingerprint(
              seg,
              captionSettings,
              globalFraming,
              transcriptionVersion,
              introForSegment(introClip, seg.id, introFirstSegmentId),
            );
      const isStale = isSegmentRenderStale(cached, contentHash);

      let renderStatus: "pending" | "rendering" | "completed" | "failed" =
        "pending";
      let downloadUrl: string | undefined;

      if (isProcessing && download) {
        renderStatus = download.status as typeof renderStatus;
        downloadUrl = download.downloadUrl;
      } else if (cached?.url && !isStale) {
        renderStatus = "completed";
        downloadUrl = cached.url;
      } else if (cached?.url && isStale) {
        renderStatus = "completed";
      }

      const durationSec = Math.max(0, seg.endTime - seg.startTime);
      // The intro clip is part of this part's file: say so, with the length the file will have
      const intro = introForSegment(introClip, seg.id, introFirstSegmentId);

      return {
        id: seg.id,
        label: seg.title,
        index: index + 1,
        description: seg.description,
        duration: intro ? `${formatSceneDuration(durationSec + intro.durationSec)} with intro` : formatSceneDuration(durationSec),
        isSelected,
        renderStatus,
        downloadUrl,
        isStale,
        showRerender: isStale && !isProcessing,
        showDownload: !!downloadUrl && !isStale && renderStatus === "completed",
      };
    });
  }, [
    segments,
    introClip,
    introFirstSegmentId,
    segmentDownloads,
    cachedRenderMap,
    selectedSegmentIds,
    isProcessing,
    captionSettings,
    globalFraming,
    transcriptionVersion,
  ]);

  const metadataDisabled = !metadataEnabled || isProcessing || agentRunning;
  const descriptiveChildrenDisabled = !descriptiveTab || metadataDisabled;
  const aeoChildrenDisabled = !aeoEnabled || metadataDisabled;

  const selectedMetadataRows = useMemo(() => {
    return segments
      .map((seg, index) => ({ segment: seg, index: index + 1 }))
      .filter(({ segment }) => selectedSegmentIds.has(segment.id))
      .map(({ segment, index }) => {
        const meta = cachedMetadataMap.get(segment.id);
        const stale = isSegmentMetadataStale(
          meta,
          segment.startTime,
          segment.endTime,
          metadataOptions,
        );
        return { segment, meta, index, stale };
      });
  }, [segments, selectedSegmentIds, cachedMetadataMap, metadataOptions]);

  return (
    <div className="flex flex-col flex-1 min-h-0 gap-4 sm:gap-5">
      <header className="shrink-0">
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight">Export</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Choose scenes and export settings, then render your microseries.
        </p>
      </header>

      <IntroClipControl projectId={projectId} disabled={isProcessing || agentRunning} />

      {clientOutdated && (
        <div className="shrink-0 flex items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          <span>
            ZeeVee was updated. Reload to see which scenes are up to date.
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => window.location.reload()}
          >
            Reload
          </Button>
        </div>
      )}

      {(isProcessing ||
        status === "failed" ||
        packageStatus === "bundling" ||
        packageStatus === "failed") && (
        <div className="shrink-0 space-y-2 rounded-lg border border-border bg-card px-4 py-3">
          {isProcessing && (
            <>
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">
                  {status === "starting"
                    ? "Preparing export…"
                    : `Rendering ${completedCount} of ${renderingSegmentCount} scenes${
                        retryingCount > 0
                          ? ` · retrying ${retryingCount} after an AWS capacity hiccup`
                          : ""
                      }`}
                </span>
                <span className="font-mono text-xs tabular-nums">
                  {progress}%
                </span>
              </div>
              <Progress value={progress} className="h-1.5" />
              {error && (
                <p className="text-xs text-destructive">{error}</p>
              )}
            </>
          )}
          {packageStatus === "bundling" && !isProcessing && (
            <>
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">
                  {packageProgress?.label ?? "Preparing download…"}
                </span>
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
              </div>
              {packageProgress && packageProgress.total > 0 && (
                <Progress
                  value={Math.round(
                    (packageProgress.completed / packageProgress.total) * 100,
                  )}
                  className="h-1.5"
                />
              )}
            </>
          )}
          {status === "failed" && (
            <div className="flex items-start gap-2 text-sm text-destructive">
              <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">Export failed</p>
                {error && (
                  <p className="text-xs text-destructive/80 mt-0.5">{error}</p>
                )}
              </div>
            </div>
          )}
          {packageStatus === "failed" && status !== "failed" && (
            <div className="flex items-start justify-between gap-3 text-sm text-destructive">
              <div className="flex items-start gap-2 min-w-0">
                <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="font-medium">Could not prepare download folder</p>
                  {packageError && (
                    <p className="text-xs text-destructive/80 mt-0.5">
                      {packageError}
                    </p>
                  )}
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="shrink-0 h-7 px-2 text-xs text-destructive hover:text-destructive"
                onClick={() => void runPackageDownload()}
                disabled={!allSelectedRenderedAndFresh}
              >
                Retry
              </Button>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-col flex-1 min-h-0 rounded-xl border border-border bg-card shadow-sm overflow-hidden">
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain lg:overflow-hidden">
          <ExportColumns
            columnFlex={exportColumnFlex}
            containerRef={exportColumnsRef}
            onResizeStart={handleExportColumnResizeStart}
          >
            {/* Scenes */}
            <ExportColumn className="lg:min-w-0">
              <ColumnHeader
                title="Scenes"
                trailing={
                  <div className="flex items-center gap-3">
                    {!isProcessing && (
                      <div className="flex items-center gap-1.5 text-xs">
                        <button
                          type="button"
                          onClick={selectAll}
                          className="text-muted-foreground hover:text-foreground transition-colors"
                        >
                          All
                        </button>
                        <span className="text-muted-foreground/40">/</span>
                        <button
                          type="button"
                          onClick={selectNone}
                          className="text-muted-foreground hover:text-foreground transition-colors"
                        >
                          None
                        </button>
                      </div>
                    )}
                    <span className="text-xs font-medium tabular-nums text-muted-foreground bg-muted px-2 py-0.5 rounded-full">
                      {selectedSegmentIds.size}/{segments.length}
                    </span>
                  </div>
                }
              />
              <ScrollArea className="lg:flex-1 lg:min-h-0 max-h-[min(50dvh,22rem)] lg:max-h-none">
                <div className="p-2">
                  {segmentRows.map((row) => {
                    const canSelect = !isProcessing;
                    const isRendering =
                      isProcessing &&
                      segmentDownloads.some(
                        (d) =>
                          d.segmentId === row.id && d.status === "rendering",
                      );

                    return (
                      <div
                        key={row.id}
                        className={cn(
                          "group relative flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors",
                          canSelect && "cursor-pointer",
                          row.isSelected
                            ? "bg-primary/10"
                            : "hover:bg-muted/50",
                        )}
                        role={canSelect ? "button" : undefined}
                        tabIndex={canSelect ? 0 : undefined}
                        onClick={
                          canSelect ? () => toggleSegment(row.id) : undefined
                        }
                        onKeyDown={
                          canSelect
                            ? (e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  toggleSegment(row.id);
                                }
                              }
                            : undefined
                        }
                      >
                        <div className="shrink-0">
                          {isProcessing ? (
                            <SceneStatusIcon status={row.renderStatus} />
                          ) : (
                            <Checkbox
                              checked={row.isSelected}
                              onCheckedChange={() => toggleSegment(row.id)}
                              onClick={(e) => e.stopPropagation()}
                            />
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <span className="text-sm font-medium leading-snug line-clamp-2">
                            {formatSegmentLabel(row.index, row.label)}
                          </span>
                        </div>

                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground self-center">
                          {row.duration}
                        </span>

                        {row.showDownload && (
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="shrink-0 h-8 w-8 text-muted-foreground hover:text-foreground"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDownload(
                                row.downloadUrl!,
                                row.id,
                                row.index,
                                row.label,
                              );
                            }}
                            aria-label={`Download ${row.label}`}
                          >
                            <Download className="h-4 w-4" />
                          </Button>
                        )}

                        {row.showRerender && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="shrink-0 h-8 gap-1.5 px-2 text-xs text-primary hover:text-primary"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRerenderSegment(row.id);
                            }}
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            Re-render
                          </Button>
                        )}

                        {isRendering && (
                          <div className="shrink-0 h-8 w-8 flex items-center justify-center">
                            <Loader2 className="h-4 w-4 animate-spin text-primary" />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </ScrollArea>
            </ExportColumn>

            {/* Metadata */}
            <ExportColumn className="lg:min-h-0 lg:flex-1">
              <ColumnHeader
                title="Metadata"
                trailing={
                  <div className="flex items-center gap-2">
                    {metadataEnabled && metadataLoading && (
                      <span className="text-[10px] text-muted-foreground hidden sm:inline">
                        Generating…
                      </span>
                    )}
                    {metadataEnabled &&
                      !metadataLoading &&
                      staleMetadataSegmentIds.length > 0 && (
                        <span className="text-[10px] text-amber-600 dark:text-amber-500 hidden sm:inline">
                          Updating {staleMetadataSegmentIds.length}…
                        </span>
                      )}
                    {metadataLoading && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                    )}
                    <Switch
                      checked={metadataEnabled}
                      onCheckedChange={setMetadataEnabled}
                      disabled={isProcessing}
                      aria-label="Include metadata"
                    />
                  </div>
                }
              />

              {agentRunning ? (
                // Showing the current rows here would be showing metadata for
                // scenes the agent may be about to move, retitle or drop.
                <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                  <Sparkles className="h-5 w-5 text-muted-foreground" />
                  <p className="text-sm font-medium">IQ is building your cut</p>
                  <p className="max-w-xs text-xs text-muted-foreground">
                    Descriptions, tags and thumbnails are written as it
                    finishes. This panel updates on its own.
                  </p>
                </div>
              ) : !metadataEnabled ? (
                <div className="flex flex-1 items-center justify-center px-6 py-12 text-center">
                  <p className="text-sm text-muted-foreground">
                    Metadata export is off. Toggle on to generate titles,
                    descriptions, and thumbnails.
                  </p>
                </div>
              ) : selectedMetadataRows.length === 0 ? (
                <div className="flex flex-1 items-center justify-center px-6 py-12 text-center">
                  <p className="text-sm text-muted-foreground">
                    Select scenes to preview their metadata.
                  </p>
                </div>
              ) : (
                <div
                  className={cn(
                    "flex flex-col min-h-0 flex-1",
                    metadataDisabled && "opacity-50 pointer-events-none",
                  )}
                >
                  {metadataError && (
                    <div className="shrink-0 px-4 py-2 border-b border-border bg-destructive/5 flex items-center justify-between gap-2">
                      <p className="text-xs text-destructive">
                        {metadataError}
                      </p>
                      {staleMetadataSegmentIds.length > 0 && !metadataLoading && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-xs text-destructive hover:text-destructive"
                          onClick={() => {
                            setMetadataError(null);
                            runMetadataGeneration(staleMetadataSegmentIds);
                          }}
                        >
                          <RefreshCw className="h-3 w-3 mr-1" />
                          Retry
                        </Button>
                      )}
                    </div>
                  )}
                  <ScrollArea className="flex-1 min-h-0 max-h-[min(55dvh,28rem)] lg:max-h-none">
                    <div className="p-3 space-y-3">
                      {selectedMetadataRows.map(
                        ({ segment, meta, index, stale }) => (
                          <MetadataSceneCard
                            key={segment.id}
                            projectId={projectId}
                            segmentId={segment.id}
                            index={index}
                            segmentTitle={segment.title}
                            meta={meta}
                            stale={stale}
                            loading={metadataLoading}
                            includeTitles={includeTitles}
                            includeDescriptions={includeDescriptions}
                            includeThumbnails={includeThumbnails}
                            descriptionLengths={descriptionLengths}
                            descriptiveTab={descriptiveTab}
                            mood={mood}
                            theme={theme}
                            tone={tone}
                            includeIab={aeoEnabled && includeIab}
                            iabFormFactor={iabFormFactor}
                            iabGenres={iabGenres}
                            iabTopics={iabTopics}
                            contentAdvisory={aeoEnabled && contentAdvisory}
                            startTime={segment.startTime}
                            endTime={segment.endTime}
                            aeo={
                              aeoEnabled
                                ? {
                                    flags: aeoFlags,
                                    platforms: aeoPlatforms,
                                    showInfo: showInfo ?? {},
                                    wordCount: countWordsInRange(
                                      editorCaptions,
                                      segment.startTime,
                                      segment.endTime,
                                    ),
                                  }
                                : undefined
                            }
                            error={metadataSegmentErrors.get(segment.id)}
                            warning={metadataSegmentWarnings.get(segment.id)}
                          />
                        ),
                      )}
                    </div>
                  </ScrollArea>
                </div>
              )}
            </ExportColumn>

            {/* Configuration */}
            <ExportColumn>
              <ColumnHeader title="Configuration" />
              <div className="px-4 py-4 space-y-6 lg:flex-1 lg:min-h-0 lg:overflow-y-auto">
                <ConfigSection
                  title="Descriptive Metadata"
                  subtitle="What the clip is and how it feels"
                >
                  <div
                    className={cn(
                      "space-y-4",
                      metadataDisabled && "opacity-50 pointer-events-none",
                    )}
                  >
                    <OptionRow
                      id="meta-titles"
                      label="Titles"
                      checked={includeTitles}
                      onCheckedChange={setIncludeTitles}
                      disabled={metadataDisabled}
                    />
                    <div className="space-y-2">
                      <OptionRow
                        id="meta-descriptions"
                        label="Descriptions"
                        checked={includeDescriptions}
                        onCheckedChange={setIncludeDescriptions}
                        disabled={metadataDisabled}
                      />
                      <NestedGroup
                        disabled={!includeDescriptions || metadataDisabled}
                      >
                        <div className="space-y-2.5">
                          {DESCRIPTION_LENGTH_OPTIONS.map((opt) => (
                            <OptionRow
                              key={opt.value}
                              id={`desc-${opt.value}`}
                              label={opt.label}
                              checked={descriptionLengths.has(opt.value)}
                              onCheckedChange={() =>
                                toggleDescriptionLength(opt.value)
                              }
                              disabled={
                                !includeDescriptions || metadataDisabled
                              }
                            />
                          ))}
                        </div>
                      </NestedGroup>
                    </div>
                    <OptionRow
                      id="meta-thumbnails"
                      label="Thumbnails"
                      checked={includeThumbnails}
                      onCheckedChange={setIncludeThumbnails}
                      disabled={metadataDisabled}
                    />
                    <div className="space-y-2">
                      <OptionRow
                        id="meta-descriptive"
                        label="Descriptive Tags"
                        checked={descriptiveTab}
                        onCheckedChange={setDescriptiveTab}
                        disabled={metadataDisabled}
                      />
                      <NestedGroup disabled={descriptiveChildrenDisabled}>
                        <OptionRow
                          id="meta-mood"
                          label="Mood"
                          checked={mood}
                          onCheckedChange={setMood}
                          disabled={descriptiveChildrenDisabled}
                        />
                        <OptionRow
                          id="meta-theme"
                          label="Theme"
                          checked={theme}
                          onCheckedChange={setTheme}
                          disabled={descriptiveChildrenDisabled}
                        />
                        <OptionRow
                          id="meta-tone"
                          label="Tone"
                          checked={tone}
                          onCheckedChange={setTone}
                          disabled={descriptiveChildrenDisabled}
                        />
                      </NestedGroup>
                    </div>
                  </div>
                </ConfigSection>

                <Separator />

                <ConfigSection
                  title="Search, Targeting & AEO"
                  subtitle="How engines, platforms and buyers find it"
                  trailing={
                    <Switch
                      checked={aeoEnabled}
                      onCheckedChange={setAeoEnabled}
                      disabled={metadataDisabled}
                      aria-label="Include search, targeting and AEO metadata"
                    />
                  }
                >
                  <div
                    className={cn(
                      "space-y-5",
                      aeoChildrenDisabled && "opacity-50 pointer-events-none",
                    )}
                  >
                    {AEO_OPTION_GROUPS.map((group) => (
                      <div key={group.title} className="space-y-2.5">
                        <ConfigSubheading>{group.title}</ConfigSubheading>
                        {group.items.map((item) => (
                          <OptionRow
                            key={item.key}
                            id={`aeo-${item.key}`}
                            label={item.label}
                            checked={aeoFlags[item.key]}
                            onCheckedChange={(v) => setAeoFlag(item.key, v)}
                            disabled={aeoChildrenDisabled}
                          />
                        ))}
                        {group.title === "Entities" && (
                          <ShowInfoForm
                            value={showInfoDraft}
                            onChange={setShowInfoDraft}
                            onSave={saveShowInfo}
                            loading={showInfo === null}
                            saving={showInfoSaving}
                            dirty={showInfoDirty}
                            error={showInfoError}
                            disabled={aeoChildrenDisabled || !assetId}
                          />
                        )}
                      </div>
                    ))}

                    <div className="space-y-2.5">
                      <ConfigSubheading>Platform packaging</ConfigSubheading>
                      <p className="text-[11px] text-muted-foreground -mt-1">
                        Per-platform titles, descriptions &amp; chapters
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {PLATFORM_ORDER.map((platform) => {
                          const on = aeoPlatforms.has(platform);
                          return (
                            <button
                              key={platform}
                              type="button"
                              aria-pressed={on}
                              disabled={aeoChildrenDisabled}
                              onClick={() => toggleAeoPlatform(platform)}
                              className={cn(
                                "rounded-full border px-2.5 py-1 text-xs transition-colors",
                                on
                                  ? "border-primary/60 bg-primary/15 text-foreground"
                                  : "border-border text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {PLATFORM_LABELS[platform]}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      <ConfigSubheading>Audience targeting</ConfigSubheading>
                      <OptionRow
                        id="aeo-iab-topics"
                        label="IAB Topics"
                        checked={iabTopics}
                        onCheckedChange={setIabTopics}
                        disabled={aeoChildrenDisabled}
                      />
                      <OptionRow
                        id="meta-iab-form-factor"
                        label="Form Factor"
                        checked={iabFormFactor}
                        onCheckedChange={setIabFormFactor}
                        disabled={aeoChildrenDisabled}
                      />
                      <OptionRow
                        id="meta-iab-genres"
                        label="Genres"
                        checked={iabGenres}
                        onCheckedChange={setIabGenres}
                        disabled={aeoChildrenDisabled}
                      />
                      <OptionRow
                        id="meta-advisory"
                        label="Content Advisory"
                        checked={contentAdvisory}
                        onCheckedChange={setContentAdvisory}
                        disabled={aeoChildrenDisabled}
                      />
                      <OptionRow
                        id="aeo-content-rating"
                        label="Content Rating"
                        checked={aeoFlags.contentRating}
                        onCheckedChange={(v) => setAeoFlag("contentRating", v)}
                        disabled={aeoChildrenDisabled}
                      />
                    </div>
                  </div>
                </ConfigSection>

                <Separator />

                <ConfigSection
                  title="Ads"
                  trailing={
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-medium text-muted-foreground bg-muted px-1.5 py-0.5 rounded">
                        Coming soon
                      </span>
                      <Switch
                        checked={adsEnabled}
                        onCheckedChange={setAdsEnabled}
                        disabled={isProcessing}
                        aria-label="Enable ads"
                      />
                    </div>
                  }
                >
                  <div
                    className={cn(
                      "space-y-4",
                      (!adsEnabled || isProcessing) &&
                        "opacity-50 pointer-events-none",
                    )}
                  >
                    <div>
                      <Label className="text-xs text-muted-foreground">
                        Ad Load
                      </Label>
                      <input
                        type="range"
                        min={1}
                        max={15}
                        value={adLoad}
                        onChange={(e) => setAdLoad(Number(e.target.value))}
                        className="mt-2 w-full h-1.5 accent-primary cursor-pointer"
                        disabled={!adsEnabled || isProcessing}
                      />
                      <div className="flex justify-between text-[10px] text-muted-foreground mt-1">
                        <span>1</span>
                        <span className="font-medium text-foreground tabular-nums">
                          {adLoad}
                        </span>
                        <span>15</span>
                      </div>
                    </div>
                    <div>
                      <Label className="text-xs text-muted-foreground mb-2 block">
                        Placement
                      </Label>
                      <div className="flex flex-wrap gap-x-4 gap-y-2">
                        <OptionRow
                          id="ad-pre"
                          label="Pre"
                          checked={adPre}
                          onCheckedChange={setAdPre}
                        />
                        <OptionRow
                          id="ad-mid"
                          label="Mid"
                          checked={adMid}
                          onCheckedChange={setAdMid}
                        />
                        <OptionRow
                          id="ad-post"
                          label="Post"
                          checked={adPost}
                          onCheckedChange={setAdPost}
                        />
                      </div>
                    </div>
                  </div>
                </ConfigSection>

                <Separator />

                <ConfigSection
                  title="Captions"
                  subtitle="Burned into the picture, or as .srt and .vtt files beside each video"
                >
                  <RadioGroup
                    name="caption-delivery"
                    value={captionDelivery}
                    onChange={(v) => setCaptionDelivery(v as CaptionDelivery)}
                    options={[
                      { value: "burned", label: "Burned into the video" },
                      { value: "files", label: "Caption files only (clean video)" },
                      { value: "both", label: "Both" },
                    ]}
                    disabled={isProcessing}
                  />
                  {captionDelivery !== "files" && (
                    <label className="mt-3 flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={captionPlacement === "shorts"}
                        disabled={isProcessing}
                        onChange={(e) => dispatch(setCaptionExportChoice({ placement: e.target.checked ? "shorts" : "studio" }))}
                      />
                      <span>
                        Place for YouTube Shorts
                        <span className="block text-xs text-muted-foreground">
                          Moves captions up and left, clear of YouTube's side buttons and the title at the bottom. Studio's preview shows
                          where they'll sit.
                        </span>
                      </span>
                    </label>
                  )}
                </ConfigSection>

                <Separator />

                <ConfigSection
                  title="Video Format"
                  trailing={
                    <span className="text-[10px] font-medium text-muted-foreground bg-muted px-1.5 py-0.5 rounded">
                      Coming soon
                    </span>
                  }
                >
                  <RadioGroup
                    name="video-format"
                    value={videoFormat}
                    onChange={setVideoFormat}
                    options={[
                      { value: "mp4-h264", label: "MP4 (H.264)" },
                      { value: "mp4-h265", label: "MP4 (H.265)" },
                      { value: "mov", label: ".MOV" },
                      { value: "webm", label: "WebM" },
                    ]}
                    disabled={isProcessing}
                  />
                </ConfigSection>
              </div>
            </ExportColumn>
          </ExportColumns>
        </div>

        <footer className="shrink-0 flex flex-col gap-3 border-t border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5 sm:py-4">
          <p className="text-xs text-muted-foreground sm:min-w-0 sm:flex-1">
            {agentRunning
              ? "IQ is still working on this cut. Export unlocks when it finishes."
              : isProcessing
              ? "Export in progress — you can leave and return later."
              : packageStatus === "bundling"
                ? "Export complete. Packing videos, poster art, thumbnails, and metadata…"
                : hasAnySelection && selectedEditedCount > 0
                  ? `Download hidden: ${selectedEditedCount} scene${selectedEditedCount === 1 ? " has" : "s have"} changed since last rendered (edits or a renderer update)${selectedUnrenderedCount > 0 ? ` and ${selectedUnrenderedCount} ${selectedUnrenderedCount === 1 ? "hasn't" : "haven't"} been rendered` : ""}. Render ${selectedNeedingRenderCount === 1 ? "it" : "them"} to update the download; unchanged scenes are reused.`
                  : hasAnySelection && selectedUnrenderedCount > 0 && someRendered
                    ? `${selectedUnrenderedCount} selected scene${selectedUnrenderedCount === 1 ? " hasn't" : "s haven't"} been rendered yet. Rendered scenes are reused.`
                    : packageStatus === "failed"
                      ? "The download folder could not be prepared."
                      : packageStatus === "ready" && folderMatchesSelection
                        ? "Export complete. Your organized download folder is ready."
                        : hasAnySelection
                      ? `${selectedSegmentIds.size} scene${selectedSegmentIds.size === 1 ? "" : "s"} selected`
                      : "Select at least one scene to export"}
          </p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:shrink-0">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleDone}
              className="w-full sm:w-auto"
            >
              {/* Leaving doesn't stop a running export; it resumes on return. */}
              {isProcessing
                ? "Close"
                : status === "completed" || someRendered
                  ? "Done"
                  : "Cancel"}
            </Button>
            {status === "rendering" && jobId && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleCancelExport()}
                disabled={cancelling}
                className="w-full sm:w-auto"
              >
                {cancelling ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <XCircle className="h-4 w-4 mr-2" />
                )}
                Cancel export
              </Button>
            )}
            {metadataEnabled &&
              hasAnySelection &&
              (status === "completed" || someRendered) && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleDownloadMetadataJson}
                  className="w-full sm:w-auto"
                >
                  <Download className="h-4 w-4 mr-2" />
                  Metadata JSON
                </Button>
              )}
            {allSelectedRenderedAndFresh &&
              packageStatus === "ready" && folderMatchesSelection &&
              packageDownloadUrl && (
                <Button
                  asChild
                  size="sm"
                  className="w-full sm:w-auto"
                >
                  <a
                    href={packageDownloadUrl}
                    download={packageFilename || "export.zip"}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <FolderDown className="h-4 w-4 mr-2" />
                    Download folder
                  </a>
                </Button>
              )}
            {allSelectedRenderedAndFresh &&
              (packageStatus !== "ready" || !folderMatchesSelection) && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void runPackageDownload()}
                  disabled={packageStatus === "bundling" || agentRunning}
                  className="w-full sm:w-auto"
                >
                  {packageStatus === "bundling" ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <FolderDown className="h-4 w-4 mr-2" />
                  )}
                  {packageStatus === "failed"
                    ? "Retry folder"
                    : "Prepare folder"}
                </Button>
              )}
            {allSelectedRenderedAndFresh && !isProcessing && (
              <YouTubePublishButton
                projectId={projectId}
                segmentIds={[...selectedSegmentIds]}
                disabled={agentRunning}
              />
            )}
            {!isProcessing && (
              <Button
                size="sm"
                variant={allSelectedRenderedAndFresh ? "outline" : "default"}
                onClick={() => void handleStartRender(allSelectedRenderedAndFresh)}
                disabled={!hasAnySelection || agentRunning}
                className="w-full sm:w-auto sm:min-w-[120px]"
                title={
                  allSelectedRenderedAndFresh
                    ? "Render every selected scene again from scratch"
                    : undefined
                }
              >
                {agentRunning ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : allSelectedRenderedAndFresh ? (
                  <RefreshCw className="h-4 w-4 mr-2" />
                ) : (
                  <Save className="h-4 w-4 mr-2" />
                )}
                {agentRunning
                  ? "IQ is working"
                  : allSelectedRenderedAndFresh
                    ? "Re-render all"
                    : someRendered && selectedNeedingRenderCount < selectedSegmentIds.size
                      ? `${status === "failed" ? "Retry" : "Render"} ${selectedNeedingRenderCount} scene${selectedNeedingRenderCount === 1 ? "" : "s"}`
                      : status === "failed"
                        ? "Retry"
                        : "Export"}
              </Button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}

/**
 * Scene thumbnail with its Thumbnail Runbook review: flags, the runner-up,
 * and "Use runner-up" (runbook Step 8: a human signs off).
 */
function SceneThumbnail({
  projectId,
  segmentId,
  meta,
  isGenerating,
}: {
  projectId: string;
  segmentId: string;
  meta: SegmentMetadataCache | undefined;
  isGenerating: boolean;
}) {
  const dispatch = useDispatch();
  const allMetadata = useSelector((state: RootState) => state.editor.segmentMetadata);
  const [swapping, setSwapping] = useState(false);
  const [swapError, setSwapError] = useState<string | null>(null);
  const review = meta?.thumbnailReview;
  const runnerUp = review?.runnerUp;
  const flags = review?.flags ?? [];

  const useRunnerUp = async () => {
    if (!runnerUp) return;
    setSwapping(true);
    setSwapError(null);
    try {
      // Each pick is a new file, so its signed URL is new too. Never add a query
      // parameter to a signed CDN URL: it breaks the signature and the image 403s.
      const { segment: fresh } = await chooseThumbnail(projectId, segmentId, runnerUp.index);
      dispatch(
        setSegmentMetadata(
          (allMetadata ?? []).map((m) => (m.segmentId === segmentId ? { ...m, ...fresh } : m)),
        ),
      );
    } catch (err) {
      setSwapError(err instanceof Error ? err.message : "Swap failed");
    } finally {
      setSwapping(false);
    }
  };

  return (
    <div className="w-[128px] shrink-0 self-start space-y-1">
      <div className="relative w-[128px] h-[72px] rounded-md overflow-hidden bg-muted">
        {meta?.thumbnailUrl ? (
          <img src={meta.thumbnailUrl} alt="" className="size-full object-cover" />
        ) : (
          <div className="size-full flex items-center justify-center">
            {isGenerating ? (
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            ) : (
              <span className="text-[10px] text-muted-foreground">No thumbnail</span>
            )}
          </div>
        )}
        {flags.length > 0 && (
          <span
            className="absolute top-1 right-1 rounded bg-amber-400 px-1 text-[9px] font-bold text-stone-900"
            title={flags.join("\n")}
          >
            {flags.length} flag{flags.length > 1 ? "s" : ""}
          </span>
        )}
      </div>
      {review && (
        <p className="text-[10px] leading-tight text-muted-foreground" title={review.rationale}>
          {[review.emotion, review.spoilerSensitivity !== "Low" ? `${review.spoilerSensitivity} spoiler risk` : null]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {runnerUp && (
        <button
          type="button"
          onClick={useRunnerUp}
          disabled={swapping}
          className="group flex w-full items-center gap-1.5 rounded-md border border-border p-1 text-left hover:bg-muted disabled:opacity-60"
          title="Use the runner-up frame as this scene's thumbnail"
        >
          {runnerUp.url ? (
            <img src={runnerUp.url} alt="" className="h-[27px] w-12 rounded-sm object-cover" />
          ) : null}
          <span className="text-[10px] font-semibold leading-tight">
            {swapping ? "Swapping…" : "Use runner-up"}
          </span>
        </button>
      )}
      {swapError && <p className="text-[10px] text-red-500">{swapError}</p>}
    </div>
  );
}

function MetadataSceneCard({
  projectId,
  segmentId,
  index,
  segmentTitle,
  meta,
  stale,
  loading,
  includeTitles,
  includeDescriptions,
  includeThumbnails,
  descriptionLengths,
  descriptiveTab,
  contentAdvisory,
  mood,
  theme,
  tone,
  includeIab,
  iabFormFactor,
  iabGenres,
  iabTopics,
  startTime,
  endTime,
  aeo,
  error,
  warning,
}: {
  projectId: string;
  segmentId: string;
  index: number;
  segmentTitle: string;
  meta: SegmentMetadataCache | undefined;
  stale: boolean;
  loading: boolean;
  includeTitles: boolean;
  includeDescriptions: boolean;
  includeThumbnails: boolean;
  descriptionLengths: Set<DescriptionLength>;
  descriptiveTab: boolean;
  contentAdvisory: boolean;
  mood: boolean;
  theme: boolean;
  tone: boolean;
  includeIab: boolean;
  iabFormFactor: boolean;
  iabGenres: boolean;
  iabTopics: boolean;
  startTime: number;
  endTime: number;
  aeo?: AeoCardContext;
  error?: string;
  warning?: string;
}) {
  const isGenerating = stale && loading;
  const contentAdvisoryTag = normalizeContentAdvisory(
    meta?.tags?.content_advisory,
  );
  const filteredIab = includeIab
    ? filterIabTagsForFields(meta?.tags?.iab, {
        formFactor: iabFormFactor,
        genres: iabGenres,
        topics: iabTopics,
      })
    : undefined;

  const iabEntries =
    filteredIab?.cat?.map((id, i) => ({
      id,
      label: filteredIab.labels?.[i] ?? id,
    })) ?? [];
  const iabFormFactors = iabEntries.filter(({ id }) =>
    IAB_FORM_FACTOR_IDS.has(id),
  );
  const iabGenreTags = iabEntries.filter(({ id }) => IAB_GENRE_IDS.has(id));
  const iabTopicTags = iabEntries.filter(({ id }) => IAB_TOPIC_IDS.has(id));

  const hasDescriptiveFields =
    descriptiveTab &&
    !!meta?.tags &&
    ((mood && !!meta.tags.mood) ||
      (theme && !!meta.tags.theme) ||
      (tone && !!meta.tags.tone));

  const aeoData = meta?.aeo;
  const flags = aeo?.flags;
  const show = aeo?.showInfo ?? {};
  const episodeLabel = formatEpisodeLabel(show);
  const showLine =
    flags?.seriesEpisode && (episodeLabel || show.series)
      ? `${formatSceneDuration(0)}–${formatSceneDuration(Math.max(0, endTime - startTime))} of ${episodeLabel || show.series}`
      : null;
  // A field still being made shows "Generating…"; one generated empty shows
  // a dash, so producers can tell "nothing found" from "not done yet".
  const pending = (
    <span className="italic text-muted-foreground">
      {isGenerating ? "Generating…" : "—"}
    </span>
  );
  const chipsOr = (items: string[] | undefined, empty = "None found") =>
    items === undefined ? (
      pending
    ) : items.length ? (
      <Chips items={items} />
    ) : (
      <span className="text-muted-foreground">{empty}</span>
    );
  const textOr = (value: string | undefined, className?: string) =>
    value === undefined ? (
      pending
    ) : value ? (
      <span className={className}>{value}</span>
    ) : (
      <span className="text-muted-foreground">—</span>
    );
  const schemaChain = [
    "Clip",
    show.episode || show.episodeTitle ? "partOfEpisode TVEpisode" : null,
    show.series ? "partOfSeries TVSeries" : null,
  ]
    .filter(Boolean)
    .join(" → ");
  const platformsOn = aeo
    ? (["youtube", "tiktok", "instagram_reels", "youtube_shorts"] as const).filter((p) =>
        aeo.platforms.has(p),
      )
    : [];
  const hasAudience =
    (includeIab && (iabTopics || iabFormFactor || iabGenres)) ||
    contentAdvisory ||
    !!flags?.contentRating;

  return (
    <div
      className={cn(
        "rounded-lg border p-3 space-y-2.5",
        stale
          ? "border-amber-500/30 bg-amber-500/[0.03]"
          : "border-border bg-card",
      )}
    >
      <div className="flex gap-3">
        {includeThumbnails && (
          <SceneThumbnail
            projectId={projectId}
            segmentId={segmentId}
            meta={meta}
            isGenerating={isGenerating}
          />
        )}

        <div className="min-w-0 flex-1 space-y-1.5">
          {includeTitles && (
            <EditableSceneTitle segmentId={segmentId} index={index} title={segmentTitle} />
          )}
          {showLine && (
            <p className="text-[11px] text-muted-foreground">{showLine}</p>
          )}

          {includeDescriptions && (
            <div className="space-y-1">
              {DESCRIPTION_LENGTH_OPTIONS.filter((opt) =>
                descriptionLengths.has(opt.value),
              ).map((opt) => {
                const text = meta?.descriptions?.[opt.value];
                return (
                  <div key={opt.value}>
                    {descriptionLengths.size > 1 && (
                      <span className="text-[10px] font-medium text-muted-foreground/80 uppercase tracking-wide">
                        {opt.label}
                      </span>
                    )}
                    <p
                      className={cn(
                        "text-xs text-muted-foreground leading-relaxed",
                        descriptionLengths.size > 1 && "mt-0.5",
                        !text && isGenerating && "italic",
                      )}
                    >
                      {text || (isGenerating ? "Generating…" : "—")}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {isGenerating && (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground mt-0.5" />
        )}
      </div>

      {(hasDescriptiveFields || aeo || hasAudience) && (
        <div className="space-y-3 pt-2 border-t border-border/60">
          {hasDescriptiveFields && meta?.tags && (
            <MetadataFieldGroup title="Descriptive">
              {mood && meta.tags.mood && (
                <MetadataField label="Mood" value={meta.tags.mood} />
              )}
              {theme && meta.tags.theme && (
                <MetadataField label="Theme" value={meta.tags.theme} />
              )}
              {tone && meta.tags.tone && (
                <MetadataField label="Tone" value={meta.tags.tone} />
              )}
            </MetadataFieldGroup>
          )}

          {aeo && flags && (
            <div className="space-y-3">
              <h4 className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-primary">
                <span className="size-1.5 rounded-[1px] bg-primary" />
                Search, Targeting &amp; AEO
              </h4>

              {(flags.seriesEpisode || flags.characters || flags.cast || flags.locations) && (
                <MetadataFieldGroup title="Entities">
                  {flags.seriesEpisode && (
                    <>
                      <MetadataField
                        label="Series"
                        value={
                          show.series || (
                            <span className="text-muted-foreground">
                              Not set (add show info)
                            </span>
                          )
                        }
                      />
                      {episodeLabel && (
                        <MetadataField label="Episode" value={episodeLabel} />
                      )}
                    </>
                  )}
                  {flags.characters && (
                    <MetadataField
                      label="Characters"
                      value={chipsOr(aeoData?.entities?.characters)}
                    />
                  )}
                  {flags.cast && (
                    <MetadataField
                      label="Cast"
                      value={
                        show.series
                          ? chipsOr(aeoData?.entities?.cast)
                          : (
                              <span className="text-muted-foreground">
                                Needs the series in show info
                              </span>
                            )
                      }
                    />
                  )}
                  {flags.locations && (
                    <MetadataField
                      label="Location"
                      value={chipsOr(aeoData?.entities?.locations)}
                    />
                  )}
                </MetadataFieldGroup>
              )}

              {(flags.searchTitle || flags.entityDescription || flags.fanAliases || flags.questions) && (
                <MetadataFieldGroup title="Search copy">
                  {flags.searchTitle && (
                    <MetadataField
                      label="Search title"
                      value={textOr(aeoData?.search?.title, "font-semibold")}
                    />
                  )}
                  {flags.entityDescription && (
                    <MetadataField
                      label="Entity-first description"
                      value={textOr(aeoData?.search?.entityDescription)}
                    />
                  )}
                  {flags.fanAliases && (
                    <MetadataField
                      label="Fan aliases"
                      value={chipsOr(aeoData?.search?.fanAliases)}
                    />
                  )}
                  {flags.questions && (
                    <MetadataField
                      label="Questions answered"
                      value={
                        aeoData?.search?.questions === undefined ? (
                          pending
                        ) : aeoData.search.questions.length ? (
                          <span className="block space-y-0.5">
                            {aeoData.search.questions.map((q) => (
                              <span key={q} className="block">
                                {q}
                              </span>
                            ))}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )
                      }
                    />
                  )}
                </MetadataFieldGroup>
              )}

              {(flags.transcript || flags.captions || flags.keyQuotes || flags.schemaOrg || flags.videoSitemap) && (
                <MetadataFieldGroup title="Text layer & structured data">
                  {(flags.transcript || flags.captions) && (
                    <MetadataField
                      label="Transcript"
                      value={[
                        "In export",
                        aeo.wordCount !== null ? `${aeo.wordCount} words` : null,
                        flags.captions ? "SRT + VTT" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    />
                  )}
                  {flags.keyQuotes && (
                    <MetadataField
                      label="Key quote"
                      value={
                        aeoData?.keyQuotes === undefined ? (
                          pending
                        ) : aeoData.keyQuotes.length ? (
                          <span className="italic">“{aeoData.keyQuotes[0]}”</span>
                        ) : (
                          <span className="text-muted-foreground">
                            No exact line found
                          </span>
                        )
                      }
                    />
                  )}
                  {flags.schemaOrg && (
                    <MetadataField
                      label="Schema.org"
                      value={<code className="text-[10px]">{schemaChain}</code>}
                    />
                  )}
                  {flags.videoSitemap && (
                    <MetadataField label="Video sitemap" value="Entry in video-sitemap.xml" />
                  )}
                </MetadataFieldGroup>
              )}

              {platformsOn.length > 0 && (
                <MetadataFieldGroup title="Platform packaging">
                  {platformsOn.map((platform) => {
                    const pkg = aeoData?.platforms?.[platform];
                    return (
                      <MetadataField
                        key={platform}
                        label={PLATFORM_LABELS[platform]}
                        value={
                          !pkg ? (
                            pending
                          ) : Object.keys(pkg).length === 0 ? (
                            <span className="text-muted-foreground">—</span>
                          ) : (
                            <span className="block space-y-0.5">
                              {pkg.title && (
                                <span className="block font-medium">{pkg.title}</span>
                              )}
                              {pkg.description && (
                                <span className="block text-muted-foreground line-clamp-2 whitespace-pre-line">
                                  {pkg.description}
                                </span>
                              )}
                              {(pkg.hashtags?.length || pkg.chapters?.length) && (
                                <span className="block text-muted-foreground">
                                  {[
                                    pkg.hashtags?.join(" "),
                                    pkg.chapters?.length
                                      ? `${pkg.chapters.length} chapters`
                                      : null,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </span>
                              )}
                            </span>
                          )
                        }
                      />
                    );
                  })}
                </MetadataFieldGroup>
              )}
            </div>
          )}

          {hasAudience && (
            <MetadataFieldGroup title="Audience targeting">
              {includeIab && iabTopics && (
                <MetadataField
                  label="IAB topics"
                  value={iabTopicTags.length ? <Chips items={iabTopicTags.map((t) => t.label)} /> : pending}
                />
              )}
              {includeIab && iabFormFactor && (
                <MetadataField
                  label="Form factor"
                  value={
                    iabFormFactors.length
                      ? iabFormFactors.map((f) => f.label).join(", ")
                      : pending
                  }
                />
              )}
              {includeIab && iabGenres && (
                <MetadataField
                  label="Genres"
                  value={iabGenreTags.length ? <Chips items={iabGenreTags.map((g) => g.label)} /> : pending}
                />
              )}
              {contentAdvisory && (
                <MetadataField
                  label="Content advisory"
                  value={
                    contentAdvisoryTag ? (
                      <Chips items={contentAdvisoryTag.split(/,\s*/)} />
                    ) : meta?.tags?.content_advisory === undefined ? (
                      pending
                    ) : (
                      <span className="text-muted-foreground">None</span>
                    )
                  }
                />
              )}
              {flags?.contentRating && (
                <MetadataField
                  label="Content rating"
                  value={textOr(aeoData?.contentRating)}
                />
              )}
            </MetadataFieldGroup>
          )}
        </div>
      )}

      {error && <p className="text-xs text-destructive">{error}</p>}
      {warning && (
        <p className="text-xs text-amber-600 dark:text-amber-500">{warning}</p>
      )}
    </div>
  );
}

interface AeoCardContext {
  flags: AeoFlags;
  platforms: Set<AeoPlatform>;
  showInfo: ShowInfo;
  /** Words in the scene's captions, or null when the transcript isn't loaded. */
  wordCount: number | null;
}

function countWordsInRange(
  captions: Array<{ startTime: number; endTime: number; speechEndTime?: number; text: string }> | undefined,
  startTime: number,
  endTime: number,
): number | null {
  if (!captions?.length) return null;
  return captions
    .filter((c) => (c.speechEndTime ?? c.endTime) > startTime && c.startTime < endTime)
    .reduce((total, c) => total + c.text.split(/\s+/).filter(Boolean).length, 0);
}

function Chips({ items }: { items: string[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {items.map((item) => (
        <span
          key={item}
          className="text-[10px] bg-muted px-1.5 py-0.5 rounded text-foreground/90"
        >
          {item}
        </span>
      ))}
    </span>
  );
}

function MetadataFieldGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <h4 className="text-[10px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
        {title}
      </h4>
      <dl className="space-y-1">{children}</dl>
    </div>
  );
}

function MetadataField({
  label,
  value,
}: {
  label: string;
  value: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-3 gap-y-0.5 items-start">
      <dt className="text-[11px] text-muted-foreground leading-snug pt-px">
        {label}
      </dt>
      <dd className="text-[11px] text-foreground leading-snug min-w-0">
        {value}
      </dd>
    </div>
  );
}

function SceneStatusIcon({
  status,
}: {
  status: "pending" | "rendering" | "completed" | "failed";
}) {
  switch (status) {
    case "rendering":
      return <Loader2 className="h-4 w-4 animate-spin text-primary" />;
    case "completed":
      return <CheckCircle2 className="h-4 w-4 text-emerald-500" />;
    case "failed":
      return <XCircle className="h-4 w-4 text-destructive" />;
    default:
      return (
        <div className="h-4 w-4 rounded border border-border bg-muted/50" />
      );
  }
}

function ExportColumns({
  children,
  columnFlex,
  containerRef,
  onResizeStart,
}: {
  children: ReactNode;
  columnFlex: number[];
  containerRef: React.RefObject<HTMLDivElement | null>;
  onResizeStart: (dividerIndex: number) => (event: React.MouseEvent) => void;
}) {
  const columns = Children.toArray(children);

  return (
    <>
      <div className="flex flex-col divide-y divide-border lg:hidden">
        {columns}
      </div>
      <div
        ref={containerRef}
        className="hidden lg:flex lg:h-full lg:min-h-0 divide-x divide-border"
      >
        {columns.map((column, index) => (
          <Fragment key={index}>
            <div
              className="flex min-h-0 min-w-0 flex-col overflow-hidden"
              style={{ flex: `${columnFlex[index] ?? 1} 1 0%` }}
            >
              {column}
            </div>
            {index < columns.length - 1 && (
              <ColumnResizeHandle onMouseDown={onResizeStart(index)} />
            )}
          </Fragment>
        ))}
      </div>
    </>
  );
}

function ColumnResizeHandle({
  onMouseDown,
}: {
  onMouseDown: (event: React.MouseEvent) => void;
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize column"
      onMouseDown={onMouseDown}
      className="group relative w-px shrink-0 cursor-col-resize touch-none select-none bg-border"
    >
      <div className="absolute inset-y-0 -left-1.5 -right-1.5 z-10" />
      <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-primary/0 transition-colors group-hover:bg-primary/40 group-active:bg-primary/60" />
    </div>
  );
}

function ExportColumn({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col min-h-0", className)}>{children}</div>
  );
}

function ColumnHeader({
  title,
  trailing,
}: {
  title: string;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 h-12 border-b border-border bg-muted/30">
      <h2 className="text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
        {title}
      </h2>
      {trailing}
    </div>
  );
}

function ConfigSection({
  title,
  subtitle,
  hint,
  disabled,
  trailing,
  children,
}: {
  title: string;
  subtitle?: string;
  hint?: string;
  disabled?: boolean;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={cn(disabled && "opacity-60")}>
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold">{title}</h3>
            {hint && (
              <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground bg-muted px-1.5 py-0.5 rounded">
                {hint}
              </span>
            )}
          </div>
          {subtitle && (
            <p className="text-[11px] text-muted-foreground mt-0.5">
              {subtitle}
            </p>
          )}
        </div>
        {trailing}
      </div>
      {children}
    </section>
  );
}

function ConfigSubheading({ children }: { children: ReactNode }) {
  return (
    <h4 className="text-[10px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
      {children}
    </h4>
  );
}

/**
 * Producer-entered facts the AEO metadata treats as true. Saved to the asset,
 * so every project cut from the same video shares them.
 */
function ShowInfoForm({
  value,
  onChange,
  onSave,
  loading,
  saving,
  dirty,
  error,
  disabled,
}: {
  value: ShowInfo;
  onChange: (value: ShowInfo) => void;
  onSave: () => void;
  loading: boolean;
  saving: boolean;
  dirty: boolean;
  error: string | null;
  disabled?: boolean;
}) {
  const field = (key: keyof ShowInfo, placeholder: string, className?: string) => (
    <Input
      value={value[key] ?? ""}
      onChange={(e) => onChange({ ...value, [key]: e.target.value })}
      placeholder={placeholder}
      aria-label={placeholder}
      disabled={disabled || loading || saving}
      className={cn("h-7 text-xs", className)}
    />
  );
  return (
    <div className="rounded-md border border-border/70 bg-muted/30 p-2.5 space-y-1.5">
      <p className="text-[11px] text-muted-foreground">
        Show info, used as fact for cast, search copy and Schema.org
      </p>
      {field("series", "Series (e.g. Star Trek: The Original Series)")}
      <div className="grid grid-cols-3 gap-1.5">
        {field("season", "Season")}
        {field("episode", "Episode")}
        {field("year", "Year")}
      </div>
      {field("episodeTitle", "Episode title")}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <span className="text-[10px] text-destructive min-h-[1em]">{error}</span>
        <Button
          type="button"
          size="sm"
          variant={dirty ? "default" : "ghost"}
          className="h-6 px-2 text-xs"
          disabled={disabled || loading || saving || !dirty}
          onClick={onSave}
        >
          {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : dirty ? "Save" : "Saved"}
        </Button>
      </div>
    </div>
  );
}

function OptionRow({
  id,
  label,
  checked,
  onCheckedChange,
  disabled,
  hint,
}: {
  id: string;
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(v) => onCheckedChange(v === true)}
        disabled={disabled}
      />
      <Label
        htmlFor={id}
        className={cn(
          "text-sm font-normal cursor-pointer leading-none",
          disabled && "text-muted-foreground cursor-not-allowed",
        )}
      >
        {label}
        {hint && (
          <span className="ml-1.5 text-[10px] text-muted-foreground">
            ({hint})
          </span>
        )}
      </Label>
    </div>
  );
}

function NestedGroup({
  children,
  disabled,
}: {
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <div
      className={cn(
        "ml-1 pl-3 border-l-2 border-border space-y-2.5",
        disabled && "opacity-50",
      )}
    >
      {children}
    </div>
  );
}

function RadioGroup<T extends string>({
  name,
  value,
  onChange,
  options,
  disabled,
}: {
  name: string;
  value: T;
  onChange: (value: T) => void;
  options: {
    value: T;
    label: string;
    disabled?: boolean;
    hint?: string;
  }[];
  disabled?: boolean;
}) {
  return (
    <div className="space-y-2.5" role="radiogroup" aria-label={name}>
      {options.map((opt) => {
        const isSelected = value === opt.value;
        const isDisabled = disabled || opt.disabled;
        return (
          <label
            key={opt.value}
            className={cn(
              "flex items-center gap-2.5 cursor-pointer",
              isDisabled && "cursor-not-allowed opacity-50",
            )}
          >
            <input
              type="radio"
              name={name}
              value={opt.value}
              checked={isSelected}
              disabled={isDisabled}
              onChange={() => onChange(opt.value)}
              className="h-4 w-4 accent-primary"
            />
            <span className="text-sm">
              {opt.label}
              {opt.hint && (
                <span className="ml-1.5 text-[10px] text-muted-foreground">
                  ({opt.hint})
                </span>
              )}
            </span>
          </label>
        );
      })}
    </div>
  );
}

/** The scene's name, edited in place: click, type, Enter (Esc cancels). */
function EditableSceneTitle({ segmentId, index, title }: { segmentId: string; index: number; title: string }) {
  const dispatch = useDispatch();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const save = () => {
    const next = draft.replace(/\s+/g, " ").trim();
    if (next && next !== title) dispatch(updateSegmentTitle({ id: segmentId, title: next }));
    setEditing(false);
  };
  if (editing) {
    return (
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") save();
          if (e.key === "Escape") setEditing(false);
        }}
        aria-label={`Name of scene ${index + 1}`}
        className="w-full rounded-md border border-border bg-background px-2 py-1 text-sm font-semibold leading-snug focus:outline-none focus:ring-2 focus:ring-brand-500/40"
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => {
        setDraft(title);
        setEditing(true);
      }}
      title="Rename this scene"
      className="group -mx-1 block w-full rounded px-1 text-left text-sm font-semibold leading-snug hover:bg-muted"
    >
      {formatSegmentLabel(index, title)}
      <Pencil className="ml-1.5 inline h-3 w-3 text-muted-foreground opacity-0 group-hover:opacity-100" />
    </button>
  );
}
