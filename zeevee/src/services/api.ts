import type { IntroClip } from "@/lib/introClip";
import axios from "axios";
import type { ShowInfo } from "@/lib/showInfo";
import type { WordEdit } from "@/remotion/captionGrouping";
import type { FramingKeyframe } from "@/remotion/types";

const API_URL = import.meta.env.VITE_API_URL;
const AUTH_KEY = "api_password";

if (!API_URL) {
  console.warn("VITE_API_URL is not defined");
}

const getAuthHeaders = () => {
  const password = localStorage.getItem(AUTH_KEY);
  return password ? { "x-api-password": password } : {};
};

// Add interceptor for 401s
axios.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response && error.response.status === 401) {
      // Redirect to signin page
      window.location.href = "/signin";
    }
    return Promise.reject(error);
  },
);

export interface UploadCredentialsResponse {
  assetId: string;
  key: string;
  bucket: string;
  region: string;
  credentials: {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken: string;
    expiration: string;
  };
}

/** Fresh credentials for an upload still in progress (they last an hour; a feature-length file can take longer). */
export const refreshUploadCredentials = async (assetId: string): Promise<UploadCredentialsResponse["credentials"]> => {
  const response = await axios.post(`${API_URL}/upload`, { refreshAssetId: assetId }, { headers: getAuthHeaders() });
  return response.data.credentials;
};

export const getUploadCredentials = async (
  fileType: string,
  metadata: Record<string, unknown>,
): Promise<UploadCredentialsResponse> => {
  let extension = fileType.split("/")[1] || "mp4";
  if (extension === "quicktime") extension = "mov";

  const response = await axios.post(
    `${API_URL}/upload`,
    {
      contentType: fileType,
      extension,
      ...metadata,
    },
    {
      headers: getAuthHeaders(),
    },
  );
  return response.data;
};

// ============================================================================
// SLIM POLLING ENDPOINTS - Use these for efficient polling
// ============================================================================

/**
 * Slim asset status list for polling. Returns only id, status, title, createdAt.
 * NO presigned URLs - use getAsset() when you need full asset with video URL.
 */
export interface SlimAssetStatus {
  id: string;
  status: string;
  title: string;
  format: string;
  createdAt: string;
  updatedAt?: string;
  /** Home-page row; null until someone picks one. */
  category?: import("@/lib/assetCategory").AssetCategory | null;
  series?: string;
  /** Official poster art (TMDB image URL), or null. */
  posterUrl?: string | null;
  /** An automatic poster lookup has run (found or not). */
  posterChecked?: boolean;
  parentTitleId?: string | null;
}

export const listAssetStatuses = async (): Promise<SlimAssetStatus[]> => {
  const response = await axios.get(`${API_URL}/assets/status`, {
    headers: getAuthHeaders(),
  });
  return response.data;
};

/**
 * Slim job status for polling. Returns only job info, no segments/captions/etc.
 * Use getProject() when you need the full project after jobs complete.
 */
export interface JobStatus {
  status: string;
  jobId?: string;
  startedAt?: string;
  completedAt?: string;
  error?: string;
  segmentCount?: number;
  segmentErrors?: Array<{ segmentId: string; error: string }>;
  segmentWarnings?: Array<{
    segmentId: string;
    code: string;
    message: string;
  }>;
}

/** Present only while an IQ agent run owns this project's cut. */
export interface AgentRunStatus {
  runId: string;
  status: string;
  stage: string;
  startedAt?: string;
}

export interface ProjectJobStatus {
  projectId: string;
  generationJob: JobStatus | null;
  framingJob: JobStatus | null;
  exportMetadataJob: JobStatus | null;
  exportPackageJob?: JobStatus | null;
  activeRenderJobId: string | null;
  /** Absent on older deployments, so treat undefined as "no agent running". */
  agentRun?: AgentRunStatus | null;
  /** Backend render fingerprint version; differs when this tab is out of date. */
  renderPipelineVersion?: number;
}

export const getProjectJobStatus = async (
  projectId: string,
): Promise<ProjectJobStatus> => {
  const response = await axios.get(`${API_URL}/projects/${projectId}/job`, {
    headers: getAuthHeaders(),
  });
  return response.data;
};

// ============================================================================
// FULL ENDPOINTS - Use these for initial load or after job completion
// ============================================================================

/**
 * Full asset list with presigned URLs. Use listAssetStatuses() for polling.
 */
export const listAssets = async () => {
  const response = await axios.get(`${API_URL}/assets`, {
    headers: getAuthHeaders(),
  });
  return response.data;
};

export const getAsset = async (assetId: string) => {
  const response = await axios.get(`${API_URL}/assets/${assetId}`, {
    headers: getAuthHeaders(),
  });
  return response.data;
};

export const updateAsset = async (
  assetId: string,
  update: {
    title?: string;
    showInfo?: ShowInfo;
    category?: import("@/lib/assetCategory").AssetCategory | null;
    /** Join under another title; null takes it back out. */
    parentTitleId?: string | null;
  },
) => {
  const response = await axios.patch(`${API_URL}/assets/${assetId}`, update, {
    headers: getAuthHeaders(),
  });
  return response.data;
};

/** Restart processing for a title that failed or stalled. */
export const reprocessAsset = async (assetId: string) => {
  const response = await axios.patch(`${API_URL}/assets/${assetId}`, { reprocess: true }, { headers: getAuthHeaders() });
  return response.data;
};

export interface PosterResult {
  tmdbId: number;
  mediaType: "movie" | "tv";
  title: string;
  year: string | null;
  posterUrl: string;
}

/** Poster art search (TMDB). Without q, searches the title's own name. */
export const searchPosterArt = async (assetId: string, q?: string) => {
  const response = await axios.get(`${API_URL}/assets/${assetId}/poster-search`, {
    headers: getAuthHeaders(),
    params: q ? { q } : {},
  });
  return response.data as { query: string; results: PosterResult[] };
};

/** Set (or with null, remove) a title's poster; or `{auto: true}` to pick an exact match. */
export const setPosterArt = async (
  assetId: string,
  body: { auto: true } | { posterUrl: string | null; tmdbId?: string },
) => {
  const response = await axios.post(`${API_URL}/assets/${assetId}/poster`, body, {
    headers: getAuthHeaders(),
  });
  return response.data as { posterUrl: string | null };
};

/** Human review: use another scored frame (usually the runner-up) as a scene's thumbnail. */
export const chooseThumbnail = async (
  projectId: string,
  segmentId: string,
  candidate: number,
) => {
  const response = await axios.post(
    `${API_URL}/projects/${projectId}/thumbnail-choice`,
    { segmentId, candidate },
    { headers: getAuthHeaders(), timeout: 120_000 },
  );
  return response.data as {
    segment: import("@/lib/segmentMetadataFingerprint").SegmentMetadataCache;
  };
};

export const createProject = async (
  assetId: string,
  metadata: Record<string, unknown>,
) => {
  const response = await axios.post(
    `${API_URL}/projects`,
    {
      assetId,
      metadata,
    },
    {
      headers: getAuthHeaders(),
    },
  );
  return response.data;
};

export const getProject = async (projectId: string) => {
  const response = await axios.get(`${API_URL}/projects/${projectId}`, {
    headers: getAuthHeaders(),
  });
  return response.data;
};

export interface Segment {
  id: string;
  startTime: number;
  endTime: number;
  title: string;
  description: string;
  characters: string[];
  sceneTags: string[];
  keyDialogue: string;
  confidence: number;
}

export interface CaptionSettings {
  enabled: boolean;
  style: {
    fontSize: number;
    fontFamily: string;
    fontWeight?: string;
    color: string;
    backgroundColor: string;
    position: { x: number; y: number };
    maxWidth: number;
    highlightColor?: string;
  };
  wordEdits?: Record<string, WordEdit>;
  activeLanguage?: string;
}

export const updateProject = async (
  projectId: string,
  data: {
    title?: string;
    segments?: Segment[];
    captionSettings?: CaptionSettings;
    globalFraming?: GlobalFramingSettings;
    metadata?: {
      userPrompt?: string | null;
      purpose?: string | null;
      format?: string | null;
      assetType?: string | null;
      platform?: string | null;
      minSegmentDuration?: number | null;
      maxSegmentDuration?: number | null;
      targetPercent?: number | null;
    };
  },
) => {
  const response = await axios.patch(`${API_URL}/projects/${projectId}`, data, {
    headers: getAuthHeaders(),
    // API Gateway gives up at 29s; a hung save must never hang Export.
    timeout: 35_000,
  });
  return response.data;
};

export const translateProjectCaptions = async (
  projectId: string,
  targetLanguage: string,
): Promise<{
  language: string;
  sourceLanguage: string;
  status: "pending" | "ready";
  cached?: boolean;
  alreadyPending?: boolean;
  translationUrl?: string | null;
  transcriptionVersion?: string;
}> => {
  const response = await axios.post(
    `${API_URL}/projects/${projectId}/captions/translate`,
    { targetLanguage },
    { headers: getAuthHeaders(), timeout: 15_000 },
  );
  return response.data;
};

export const waitForCaptionTranslation = async (
  assetId: string,
  targetLanguage: string,
  timeoutMs = 16 * 60_000,
): Promise<string> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const asset = await getAsset(assetId);
      const url = asset.translations?.[targetLanguage];
      if (typeof url === "string" && url.startsWith("http")) return url;

      const status = asset.translationStatuses?.[targetLanguage];
      if (status === "failed") {
        throw new Error(
          asset.translationErrors?.[targetLanguage] || "Translation failed",
        );
      }
    } catch (err) {
      if (!axios.isAxiosError(err)) throw err;
      const status = err.response?.status;
      if (status && status < 500 && status !== 429) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, 4_000));
  }
  throw new Error("Translation is still running. Try again shortly.");
};

export const retryAssetTranscription = async (
  assetId: string,
): Promise<{ assetId: string; transcriptionStatus: string }> => {
  const response = await axios.post(
    `${API_URL}/assets/${assetId}/transcribe`,
    {},
    { headers: getAuthHeaders() },
  );
  return response.data;
};

export const deleteProject = async (projectId: string) => {
  const response = await axios.delete(`${API_URL}/projects/${projectId}`, {
    headers: getAuthHeaders(),
  });
  return response.data;
};

export interface ProjectSummary {
  projectId: string;
  assetId: string;
  title: string;
  createdAt: string;
  segmentCount: number;
  firstSegmentStartTime: number | null;
  thumbnailUrl?: string | null;
  thumbnailStale?: boolean;
  /** Horizontal centre (0–1) of the vertical crop at the cover frame. */
  posterFocusX?: number;
}

export const listProjects = async (
  assetId?: string,
): Promise<ProjectSummary[]> => {
  const response = await axios.get(`${API_URL}/projects`, {
    params: assetId ? { assetId } : {},
    headers: getAuthHeaders(),
  });
  return response.data;
};

// ===== Export Metadata API =====

export type ExportDescriptionLength =
  | "short"
  | "two_sentences"
  | "paragraph";

export interface SegmentExportMetadata {
  segmentId: string;
  contentHash: string;
  title?: string;
  descriptions?: {
    short?: string;
    two_sentences?: string;
    paragraph?: string;
  };
  tags?: {
    content_advisory?: string;
    mood?: string;
    theme?: string;
    tone?: string;
    iab?: {
      cattax: 7;
      cat: string[];
      labels?: string[];
    };
  };
  thumbnailUrl?: string | null;
  generatedAt?: string;
}

export interface GenerateExportMetadataRequest {
  segmentIds?: string[];
  options?: {
    includeTitles?: boolean;
    includeDescriptions?: boolean;
    descriptionLengths?: ExportDescriptionLength[];
    descriptiveTags?: {
      contentAdvisory?: boolean;
      mood?: boolean;
      theme?: boolean;
      tone?: boolean;
    };
    includeIab?: boolean;
    iabFields?: {
      formFactor?: boolean;
      genres?: boolean;
      /** Content-aboutness categories. Written by the IQ agent, not requested here. */
      topics?: boolean;
    };
    includeThumbnails?: boolean;
  };
}

export interface GenerateExportMetadataResponse {
  segments: SegmentExportMetadata[];
  generated: string[];
  cached: string[];
  errors?: Array<{ segmentId: string; error: string }>;
  warnings?: Array<{ segmentId: string; code: string; message: string }>;
  projectThumbnailUrl?: string | null;
}

export interface StartEnsureThumbnailsResponse {
  message: string;
  status: "generating";
  pendingCount: number;
}

export interface CompletedEnsureThumbnailsResponse {
  projects: EnsuredProjectThumbnail[];
  status: "completed";
}

export interface EnsuredProjectThumbnail {
  projectId: string;
  thumbnailUrl: string | null;
  generated?: boolean;
  error?: string;
}

export const ensureAssetProjectThumbnails = async (
  assetId: string,
): Promise<
  CompletedEnsureThumbnailsResponse | StartEnsureThumbnailsResponse
> => {
  const response = await axios.post(
    `${API_URL}/assets/${assetId}/ensure-project-thumbnails`,
    {},
    { headers: getAuthHeaders() },
  );
  return response.data;
};

/** Poll listProjects until thumbnails are fresh or timeout. */
export const pollProjectThumbnailsReady = async (
  assetId: string,
  options: {
    pollIntervalMs?: number;
    maxWaitMs?: number;
  } = {},
): Promise<ProjectSummary[]> => {
  // Ensure-thumbnails Lambda timeout is 300s — wait slightly longer
  const { pollIntervalMs = 3000, maxWaitMs = 330_000 } = options;
  const start = Date.now();

  while (Date.now() - start < maxWaitMs) {
    const projects = await listProjects(assetId);
    const stillStale = projects.some(
      (p) => p.segmentCount > 0 && p.thumbnailStale,
    );
    if (!stillStale) return projects;
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  return listProjects(assetId);
};

export interface StartExportMetadataResponse {
  message: string;
  jobId: string;
  status: "pending" | "generating";
}

export const startExportMetadata = async (
  projectId: string,
  body: GenerateExportMetadataRequest,
): Promise<GenerateExportMetadataResponse | StartExportMetadataResponse> => {
  const response = await axios.post(
    `${API_URL}/projects/${projectId}/export-metadata`,
    body,
    { headers: getAuthHeaders() },
  );
  return response.data;
};

export const pollExportMetadataStatus = async (
  projectId: string,
  options: {
    segmentIds?: string[];
    onProgress?: (status: JobStatus) => void;
    initialDelayMs?: number;
    pollIntervalMs?: number;
    maxWaitMs?: number;
  } = {},
): Promise<GenerateExportMetadataResponse> => {
  const {
    segmentIds,
    onProgress,
    initialDelayMs = 5000,
    pollIntervalMs = 5000,
    maxWaitMs = 900_000,
  } = options;
  const startTime = Date.now();

  await new Promise((resolve) => setTimeout(resolve, initialDelayMs));

  while (Date.now() - startTime < maxWaitMs) {
    const jobStatus = await getProjectJobStatus(projectId);
    const job = jobStatus.exportMetadataJob;

    if (!job) {
      throw new Error("No export metadata job found for this project");
    }

    onProgress?.(job);

    if (job.status === "completed") {
      const project = await getProject(projectId);
      let segments: SegmentExportMetadata[] = project.segmentMetadata || [];
      if (segmentIds?.length) {
        const ids = new Set(segmentIds);
        segments = segments.filter((s) => ids.has(s.segmentId));
      }
      return {
        segments,
        generated: [],
        cached: segments.map((s) => s.segmentId),
        errors: job.segmentErrors,
        warnings: job.segmentWarnings,
        projectThumbnailUrl: project.thumbnailUrl ?? null,
      };
    }

    if (job.status === "failed") {
      const err = new Error(job.error || "Export metadata generation failed");
      if (job.segmentErrors?.length) {
        (err as Error & { segmentErrors?: typeof job.segmentErrors }).segmentErrors =
          job.segmentErrors;
      }
      throw err;
    }

    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  throw new Error("Export metadata generation timed out");
};

/** Starts generation; polls automatically when the API returns 202. */
export const generateExportMetadata = async (
  projectId: string,
  body: GenerateExportMetadataRequest,
  options?: {
    onProgress?: (status: JobStatus) => void;
  },
): Promise<GenerateExportMetadataResponse> => {
  const response = await startExportMetadata(projectId, body);
  if ("segments" in response) {
    return response;
  }
  return pollExportMetadataStatus(projectId, {
    segmentIds: body.segmentIds,
    onProgress: options?.onProgress,
  });
};


export const deleteAsset = async (assetId: string) => {
  const response = await axios.delete(`${API_URL}/assets/${assetId}`, {
    headers: getAuthHeaders(),
  });
  return response.data;
};

// ===== Render API =====

// Framing types (used for sync, not render requests)
export type AspectRatio = "9:16" | "1:1" | "16:9";
export type FramingMode = "crop" | "fit";

export interface SegmentFraming {
  aspectRatio: AspectRatio;
  mode: FramingMode;
  focusX: number;
  focusY: number;
  aiReasoning?: string;
  isAiGenerated: boolean;
}

export interface GlobalFramingSettings {
  aspectRatio: AspectRatio;
  enabled: boolean;
  // Square-top portrait mode (mirrors @/remotion/types). Only honored when enabled.
  squareTop?: boolean;
}

// Render the exact editor snapshot. Autosave can still be in flight when the
// producer starts an export, so the project record is only a legacy fallback.
export interface RenderRequest {
  outputFormat?: "mp4" | "webm";
  quality?: "draft" | "standard" | "high";
  segmentIds?: string[]; // Optional: render only specific segments (by ID)
  captionSettings?: CaptionSettings;
  segments?: Segment[];
  globalFraming?: GlobalFramingSettings;
  /** Render even if a matching render is already stored. */
  force?: boolean;
  /** Which export: the Export page's (default) or YouTube Shorts' own, kept apart. */
  target?: import("@/remotion/captionPlacement").RenderTarget;
}

export interface SegmentDownload {
  segmentId: string;
  title: string;
  status: "rendering" | "completed" | "failed";
  downloadUrl?: string;
  progress?: number;
  error?: string;
  contentHash?: string;
  /** Hit a temporary AWS error; the backend relaunches it automatically. */
  retrying?: boolean;
}

export interface RenderJobResponse {
  jobId: string;
  status: "pending" | "cutting" | "rendering" | "completed" | "failed";
  progress: number;
  segmentCount?: number;
  completedCount?: number;
  segmentDownloads?: SegmentDownload[];
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  error?: string;
  // Legacy single-video fields (deprecated)
  downloadUrl?: string;
  outputS3Uri?: string;
}

export interface ExportPackageResponse {
  status: "pending" | "packaging" | "completed" | "failed";
  jobId: string;
  filename?: string;
  downloadUrl?: string;
  error?: string;
  warnings?: string[];
  startedAt?: string;
  completedAt?: string;
}

export const startExportPackage = async (
  projectId: string,
  body: {
    segmentIds: string[];
    includeThumbnails?: boolean;
    includePoster?: boolean;
    projectTitle?: string;
    /** For the date-time in the zip name. */
    timeZone?: string;
    metadataDocument?: unknown;
    /** Caption files (.srt + .vtt) beside each scene's video. */
    captionFiles?: boolean;
    /** Search, targeting & AEO files to add to the zip. */
    aeoFiles?: {
      transcript?: boolean;
      captions?: boolean;
      schemaOrg?: boolean;
      videoSitemap?: boolean;
    };
  },
): Promise<ExportPackageResponse> => {
  const response = await axios.post(
    `${API_URL}/projects/${projectId}/export-package`,
    body,
    { headers: getAuthHeaders() },
  );
  return response.data;
};

/** Link to a scene's render that downloads as scene_NN_Title.mp4. */
export const getSceneVideoDownload = async (
  projectId: string,
  params: { segmentId: string; sceneNumber: number; title: string },
): Promise<string> => {
  const response = await axios.get(
    `${API_URL}/projects/${projectId}/export-package`,
    {
      headers: getAuthHeaders(),
      params: {
        sceneVideo: params.segmentId,
        sceneNumber: params.sceneNumber,
        title: params.title,
      },
    },
  );
  return response.data.downloadUrl;
};

export const getExportPackage = async (
  projectId: string,
): Promise<ExportPackageResponse> => {
  const response = await axios.get(
    `${API_URL}/projects/${projectId}/export-package`,
    { headers: getAuthHeaders() },
  );
  return response.data;
};

export const pollExportPackage = async (
  projectId: string,
  options: {
    signal?: AbortSignal;
    pollIntervalMs?: number;
    maxWaitMs?: number;
  } = {},
): Promise<ExportPackageResponse> => {
  const { signal, pollIntervalMs = 4000, maxWaitMs = 900_000 } = options;
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    signal?.throwIfAborted();
    const job = await getExportPackage(projectId);
    if (job.status === "completed" || job.status === "failed") return job;
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
  throw new Error("Timed out waiting for the download folder");
};

export const startRender = async (
  projectId: string,
  request: RenderRequest,
): Promise<{
  jobId: string;
  status: string;
  message?: string;
  reusedCount?: number;
  renderPipelineVersion?: number;
}> => {
  const response = await axios.post(
    `${API_URL}/projects/${projectId}/render`,
    request,
    {
      headers: getAuthHeaders(),
      // API Gateway gives up at 29s; never leave the panel stuck "Preparing".
      timeout: 35_000,
    },
  );
  return response.data;
};

/** Ends an export and frees the project for a new one. Idempotent. */
export const cancelRender = async (
  jobId: string,
): Promise<{ jobId: string; cancelled: boolean }> => {
  const response = await axios.post(
    `${API_URL}/renders/${jobId}/cancel`,
    {},
    { headers: getAuthHeaders(), timeout: 15_000 },
  );
  return response.data;
};

export const getRenderStatus = async (
  jobId: string,
): Promise<RenderJobResponse> => {
  const response = await axios.get(`${API_URL}/renders/${jobId}`, {
    headers: getAuthHeaders(),
  });
  return response.data;
};

// ===== Framing Analysis API =====

export interface FramingAnalysisResult {
  mode: "crop" | "fit";
  focusX: number;
  focusY: number;
  aiReasoning: string;
  isAiGenerated: boolean;
}

export interface AnalyzeFramingKeyframe {
  id: string;
  time: number;
  focusX: number;
  focusY: number;
  zoom: number;
  aiReasoning?: string;
  isAiGenerated: boolean;
}

export interface AnalyzeFramingResponse {
  segmentId: string | null;
  startTime: number;
  endTime: number;
  framing: FramingAnalysisResult;
  keyframes?: AnalyzeFramingKeyframe[];
}

/**
 * Start batch framing analysis for all segments (async — returns immediately).
 * Poll getProject() for framingJob status; results written to segments in DB.
 */
export interface BatchFramingSegment {
  id: string;
  startTime: number;
  endTime: number;
}

export interface StartBatchFramingResponse {
  message: string;
  jobId: string;
  status: "pending";
}

export interface FramingJob {
  status: "pending" | "analyzing" | "completed" | "failed";
  jobId: string;
  startedAt: string;
  completedAt?: string;
  segmentCount?: number;
  completedCount?: number;
  error?: string;
}

export const startBatchFraming = async (
  projectId: string,
  segments: BatchFramingSegment[],
  targetAspectRatio: "16:9" | "1:1" | "9:16" = "9:16",
): Promise<StartBatchFramingResponse> => {
  const response = await axios.post(
    `${API_URL}/projects/${projectId}/analyze-framing`,
    { segments, targetAspectRatio },
    { headers: getAuthHeaders() },
  );
  return response.data;
};

/* ---- Script-aware framing (test): a second look at each shot's crop ---- */

export interface FramingTrialShot {
  n: number;
  segmentId: string;
  start: number;
  end: number;
  changed: boolean;
  why: string;
  who: string[];
  stillUrl?: string;
}

export interface FramingTrial {
  version: number;
  status: "running" | "ready" | "failed";
  startedAt: string;
  finishedAt?: string;
  error?: string;
  shotsChecked?: number;
  shotsChanged?: number;
  segments?: Record<string, { previous: FramingKeyframe[]; next: FramingKeyframe[] }>;
  shots?: FramingTrialShot[];
}

export const startFramingTrial = async (projectId: string): Promise<FramingTrial | null> => {
  const r = await axios.post(`${API_URL}/projects/${projectId}/analyze-framing`, { director: "start" }, { headers: getAuthHeaders() });
  return (r.data?.framingTrial ?? null) as FramingTrial | null;
};

export const getFramingTrial = async (projectId: string): Promise<FramingTrial | null> => {
  const r = await axios.post(`${API_URL}/projects/${projectId}/analyze-framing`, { director: "status" }, { headers: getAuthHeaders() });
  return (r.data?.framingTrial ?? null) as FramingTrial | null;
};

/**
 * Start async framing analysis for a single segment.
 * Poll getProjectJobStatus() for framingJob; results are written to segments in DB.
 */
export const startSegmentFraming = async (
  projectId: string,
  segmentId: string,
  startTime: number,
  endTime: number,
  targetAspectRatio: "16:9" | "1:1" | "9:16" = "9:16",
): Promise<StartBatchFramingResponse> => {
  const response = await axios.post(
    `${API_URL}/projects/${projectId}/segments/${segmentId}/analyze-framing`,
    { startTime, endTime, targetAspectRatio },
    { headers: getAuthHeaders() },
  );
  return response.data;
};

/* ---- Story Map: the whole script read once and split into story units ---- */

export type StoryUnitRole =
  | "cold_open" | "setup" | "inciting" | "rising" | "turn" | "climax"
  | "resolution" | "button" | "aside" | "recap" | "tease" | "credits";

export interface StorySentence {
  id: string;
  index: number;
  start: number;
  end: number;
  text: string;
  gapBefore: number;
  gapAfter: number;
  complete: boolean;
}

export interface StorySpan {
  title: string;
  summary: string | null;
  firstUnit: string;
  lastUnit: string;
  start: number;
  end: number;
}

export interface StoryUnit {
  id: string;
  first: string;
  last: string;
  title: string;
  summary: string;
  who: string[];
  where: string | null;
  storyline: string | null;
  role: StoryUnitRole;
  standalone: number;
  strength: number;
  hook: string | null;
  payoff: string | null;
  spoiler: boolean;
  needsVisual: boolean;
  feel?: "warm" | "funny" | "tense" | "provocative" | "dark" | "low_key";
  notes: string | null;
  start: number;
  end: number;
  outerStart: number;
  outerEnd: number;
  edgeIn: "clean" | "ok" | "tight";
  edgeOut: "clean" | "ok" | "tight";
  /** Story Map v4: what it does for the story, and the cut fields the runbook uses. */
  contribution?: "core" | "supporting" | "connective" | "detour" | "plumbing" | null;
  endsOn?: "unresolved" | "resolved" | null;
  endsWith?: string | null;
  cutBefore?: Array<{ sentence: string; why: string }>;
  quotes?: Array<{ sentence: string; text: string }>;
  opener?: "strong" | "weak" | null;
}

export interface StoryMap {
  version: number;
  assetId: string;
  createdAt: string;
  editedAt?: string;
  model: string;
  duration: number;
  logline: string;
  kind: string;
  tone: string;
  characters: Array<{ name: string; description: string }>;
  storylines: Array<{ id: string; summary: string }>;
  ending: { summary: string; sentence: string | null } | null;
  acts?: StorySpan[];
  chapters?: StorySpan[];
  moments: Array<{ sentence: string; kind: string; why: string; time: number; storyPoint?: boolean }>;
  /** How much a microseries should keep (1 Everything … 5 Re-author), suggested from the story. */
  keepLevel?: { level: number; why: string } | null;
  units: StoryUnit[];
  sentences: StorySentence[];
  dialogueCoverage: number;
  repairs: string[];
}

export interface StoryMapResponse {
  status: "none" | "building" | "ready" | "failed";
  error?: string;
  updatedAt: string | null;
  map: StoryMap | null;
  shots?: { status: string; count: number | null; cuts: number[]; loudness?: number[] };
  /** Who plays each character and how famous they are (runbook fame index, 0–100). */
  cast?: { members: CastMember[] } | null;
  /** Cast names the transcription misheard, fixed in the transcript. */
  nameFixes?: Array<{ from: string; to: string; count: number }>;
}

export interface CastMember {
  character: string;
  performer: string | null;
  billing: number | null;
  views: number | null;
  fame: number | null;
}

export const getStoryMap = async (assetId: string): Promise<StoryMapResponse> => {
  const response = await axios.get(`${API_URL}/assets/${assetId}/story-map`, { headers: getAuthHeaders() });
  return response.data;
};

/** Read the script again from scratch (runs in the background). */
export const addNameFix = async (assetId: string, from: string, to: string) => {
  await axios.post(`${API_URL}/assets/${assetId}/story-map`, { action: "addNameFix", from, to }, { headers: getAuthHeaders() });
};

export const undoNameFix = async (assetId: string, from: string) => {
  await axios.post(`${API_URL}/assets/${assetId}/story-map`, { action: "undoNameFix", from }, { headers: getAuthHeaders() });
};

export const rebuildStoryMap = async (assetId: string) => {
  await axios.post(`${API_URL}/assets/${assetId}/story-map`, {}, { headers: getAuthHeaders() });
};

export type StoryMapEdit =
  | { action: "merge"; unit: string }
  | { action: "split"; unit: string; at: string }
  | { action: "edit"; unit: string; title?: string; summary?: string };

/** Correct the map: merge a unit with the next, split one, rename one. */
export const editStoryMap = async (assetId: string, edit: StoryMapEdit): Promise<StoryMap> => {
  const response = await axios.post(`${API_URL}/assets/${assetId}/story-map`, edit, { headers: getAuthHeaders() });
  return response.data.map as StoryMap;
};

/* ---- Evals: how the pipeline scores on what producers keep ---------------- */

export interface EvalGroup {
  key: string;
  n: number;
  keptRate: number | null;
  timeAgreement: number | null;
  medianEdgeMove: number | null;
  rubricOverall: number | null;
  rubric: Partial<Record<"openings" | "endings" | "story" | "selection" | "brief_fit", number>>;
}

export interface EvalItem {
  projectId: string;
  assetId: string;
  title: string;
  source: "snapshot" | "events";
  promptVersion: string;
  usedStoryMap: boolean;
  finishedAt: string;
  segments: number;
  comparison: {
    delivered: number;
    current: number;
    kept: number;
    dropped: number;
    added: number;
    keptRate: number;
    timeAgreement: number;
    medianEdgeMove: number;
    maxEdgeMove: number;
    untouched: boolean;
  } | null;
  rubric?: {
    overall: number;
    scores: Record<string, { score: number; reason: string }>;
    segmentIssues: Array<{ segment: number; issue: string }>;
    topFix: string;
  };
  error?: string;
}

export interface EvalReport {
  reportId: string;
  createdAt: string;
  finishedAt?: string;
  status: "running" | "done" | "failed";
  error?: string;
  items: EvalItem[];
  groups: EvalGroup[];
}

export const listEvalReports = async (): Promise<Array<Pick<EvalReport, "reportId" | "createdAt" | "status" | "groups"> & { items: number }>> => {
  const response = await axios.get(`${API_URL}/evals`, { headers: getAuthHeaders() });
  return response.data.reports;
};

export const getEvalReport = async (reportId: string): Promise<EvalReport> => {
  const response = await axios.get(`${API_URL}/evals/${reportId}`, { headers: getAuthHeaders() });
  return response.data;
};

export const startEval = async (opts: { rubric: boolean }): Promise<string> => {
  const response = await axios.post(`${API_URL}/evals`, opts, { headers: getAuthHeaders() });
  return response.data.reportId;
};

// ============================================================================
// Runbooks: the method each job follows, stored as versioned data
// ============================================================================

export type RunbookScope =
  | { kind: "global" }
  | { kind: "category"; value: string }
  | { kind: "series"; value: string }
  | { kind: "asset"; value: string };

/** A title runbook's read of one title, which the cut planner follows. */
export interface TitleGuide {
  focus: Array<{ name: string; why: string }>;
  parts: Array<{ label: string; firstUnit: string; lastUnit: string; keep: boolean; pull: number; why: string }>;
  cliffhangers: Array<{ sentence: string; why: string; strength: number; text?: string; time?: number }>;
  mustKeep: Array<{ unit: string; why: string }>;
}

export interface KeepLevel {
  level: number;
  name: string;
  blurb: string;
  min: number;
  max: number;
}

export interface CutSettings {
  scene: { min: number; max: number; aim: number };
  openingScenes: Array<{ min: number; max: number; aim: number; hookWeight: number }>;
  firstHookWithinSec: number;
  leadInMaxSec: number;
  keepLevels: KeepLevel[];
  suggestedLevel: Record<string, number>;
  [key: string]: unknown;
}

export interface RunbookEntry {
  id: string;
  name: string;
  job: "cut";
  scope: RunbookScope;
  liveVersion: number | null;
  versions: Array<{ version: number; createdAt: string; note: string }>;
  updatedAt: string;
}

export interface RunbookVersion {
  id: string;
  version: number;
  createdAt: string;
  note: string;
  body: string;
  settings: Partial<CutSettings>;
  guide?: TitleGuide | null;
  generated?: { model: string; promptVersion: string; storyMapCreatedAt: string } | null;
}

export interface ResolvedRunbook {
  job: "cut";
  settings: CutSettings;
  body: string;
  stamp: Array<{ id: string; name: string; version: number; scope: RunbookScope }>;
}

export const listRunbooks = async (): Promise<{ runbooks: RunbookEntry[]; defaults: { cut: CutSettings }; categories: string[] }> => {
  const response = await axios.get(`${API_URL}/runbooks`, { headers: getAuthHeaders() });
  return response.data;
};

export const getRunbook = async (id: string, version?: number): Promise<{ runbook: RunbookEntry; version: RunbookVersion }> => {
  const response = await axios.get(`${API_URL}/runbooks/${id}`, { headers: getAuthHeaders(), params: version ? { version } : undefined });
  return response.data;
};

export const createRunbook = async (input: { name: string; scope: RunbookScope; body: string; settings: Partial<CutSettings>; note?: string }): Promise<RunbookEntry> => {
  const response = await axios.post(`${API_URL}/runbooks`, { job: "cut", ...input }, { headers: getAuthHeaders() });
  return response.data.runbook;
};

export const saveRunbookVersion = async (
  id: string,
  input: { body: string; settings: Partial<CutSettings>; note?: string; name?: string; publish?: boolean },
): Promise<RunbookEntry> => {
  const response = await axios.post(`${API_URL}/runbooks/${id}`, { action: "version", ...input }, { headers: getAuthHeaders() });
  return response.data.runbook;
};

/** Make a version live (also how a rollback is done); null switches a scoped runbook off. */
export const publishRunbookVersion = async (id: string, version: number | null): Promise<RunbookEntry> => {
  const response = await axios.post(`${API_URL}/runbooks/${id}`, { action: "publish", version }, { headers: getAuthHeaders() });
  return response.data.runbook;
};

/** The runbook a cut of this title would follow. */
export const resolveRunbook = async (target: { category?: string | null; assetId?: string | null }): Promise<ResolvedRunbook> => {
  const response = await axios.get(`${API_URL}/runbooks/resolve`, {
    headers: getAuthHeaders(),
    params: { ...(target.category ? { category: target.category } : {}), ...(target.assetId ? { assetId: target.assetId } : {}) },
  });
  return response.data;
};

/** Rewrites one title's runbook (and its series runbook, if missing) from its Story Map, in the background. */
export const rewriteTitleRunbook = async (assetId: string): Promise<void> => {
  await axios.post(`${API_URL}/assets/${assetId}/title-runbook`, {}, { headers: getAuthHeaders() });
};

/** Why a runbook request failed, in the server's words when it gave them. */
export function runbookError(err: unknown): string {
  const data = (err as { response?: { data?: { error?: string; details?: string[] } } })?.response?.data;
  if (data?.error) return data.details?.length ? `${data.error}: ${data.details.join("; ")}` : data.error;
  return err instanceof Error ? err.message : "Something went wrong.";
}

// --- YouTube publishing: sign in with Google for each publish ---

export interface YouTubeSceneReadiness {
  segmentId: string;
  part: number;
  title: string;
  duration: number;
  isShort: boolean;
  rendered: boolean;
  current: boolean;
  /** The YouTube title by the series rules ("Ep 3: Hook | Title"). */
  youtubeTitle?: string | null;
}

export interface YouTubeJobScene {
  segmentId: string;
  part: number;
  title: string;
  status: "pending" | "uploading" | "uploaded" | "failed";
  url: string | null;
  isShort: boolean;
  thumbnail: "set" | "skipped" | "failed" | null;
  thumbnailNote: string | null;
  error: string | null;
}

export interface YouTubeJob {
  jobId: string;
  status: "queued" | "uploading" | "waiting_quota" | "needs_signin" | "completed" | "completed_with_errors" | "failed" | "cancelled";
  channelTitle: string;
  total: number;
  uploaded: number;
  failed: number;
  createdAt: string;
  updatedAt: string;
  message: string | null;
  stalled: boolean;
  scenes: YouTubeJobScene[];
}

export interface YouTubeProjectStatus {
  configured: boolean;
  scenes: YouTubeSceneReadiness[];
  vertical: boolean;
  captionsBurnedIn: boolean;
  /** Burned-in captions are placed clear of the Shorts buttons and title. */
  captionsShortsSafe?: boolean;
  series: string;
  job: YouTubeJob | null;
}

export const getYouTubeStatus = async (projectId: string): Promise<YouTubeProjectStatus> => {
  const response = await axios.get(`${API_URL}/projects/${projectId}/youtube`, { headers: getAuthHeaders() });
  return response.data;
};

/** The Google sign-in page; after signing in the person comes back to returnTo with ?youtube=publishing|error and the upload has started. */
export const startYouTubePublish = async (projectId: string, input: { segmentIds: string[]; returnTo: string }): Promise<string> => {
  const response = await axios.post(`${API_URL}/projects/${projectId}/youtube/publish`, input, { headers: getAuthHeaders() });
  return response.data.authUrl;
};

/** Sign in again to finish an upload that stopped (sign-in ran out, daily limit, a failure). */
export const resumeYouTubePublish = async (projectId: string, returnTo: string): Promise<string> => {
  const response = await axios.post(`${API_URL}/projects/${projectId}/youtube/resume`, { returnTo }, { headers: getAuthHeaders() });
  return response.data.authUrl;
};

export const cancelYouTubePublish = async (projectId: string): Promise<void> => {
  await axios.post(`${API_URL}/projects/${projectId}/youtube/cancel`, {}, { headers: getAuthHeaders() });
};

/** The server's reason when it gave one. */
export function youtubeError(err: unknown): string {
  const data = (err as { response?: { data?: { error?: string } } })?.response?.data;
  if (data?.error) return data.error;
  return err instanceof Error ? err.message : "Something went wrong.";
}

// --- Intro clip: a video played before the cut's parts ---

/** Uploads the file and sets it as the cut's intro clip. */
export const uploadIntroClip = async (
  projectId: string,
  file: File,
  input: { durationSec: number; placement: IntroClip["placement"] },
  onProgress?: (share: number) => void,
): Promise<IntroClip> => {
  const { data } = await axios.post(
    `${API_URL}/projects/${projectId}/intro-clip/upload`,
    { fileName: file.name, contentType: file.type },
    { headers: getAuthHeaders() },
  );
  await axios.put(data.uploadUrl, file, {
    headers: { "Content-Type": file.type },
    onUploadProgress: (e) => e.total && onProgress?.(e.loaded / e.total),
  });
  return setIntroClipOn(projectId, { key: data.key, name: file.name, ...input });
};

export const setIntroClipOn = async (
  projectId: string,
  clip: { key: string; name: string; durationSec: number; placement: IntroClip["placement"] },
): Promise<IntroClip> => {
  const response = await axios.put(`${API_URL}/projects/${projectId}/intro-clip`, clip, { headers: getAuthHeaders() });
  return response.data.introClip;
};

export const removeIntroClip = async (projectId: string): Promise<void> => {
  await axios.delete(`${API_URL}/projects/${projectId}/intro-clip`, { headers: getAuthHeaders() });
};
