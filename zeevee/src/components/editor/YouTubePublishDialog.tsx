/**
 * Publish to YouTube: sign in with Google, and the exported parts upload to
 * that account's channel, private, in series order. Qlio keeps no YouTube
 * access afterwards, so every publish (and every resume) signs in again.
 *
 * No caption tracks are sent: captions appear on YouTube only when they're
 * burned into the export (the cut's caption setting).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, XCircle, Youtube } from "lucide-react";
import { useDispatch, useSelector } from "react-redux";
import { Button } from "@/components/ui/button";
import type { RootState } from "@/store/store";
import { finalizeSegmentEdit, updateSegmentTime } from "@/store/editorSlice";
import { SHORTS_MAX_SEC, shortsTrimEnd } from "@/lib/shortsTrim";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  cancelYouTubePublish,
  getRenderStatus,
  getYouTubeStatus,
  startRender,
  resumeYouTubePublish,
  startYouTubePublish,
  youtubeError,
  type YouTubeJob,
  type YouTubeProjectStatus,
} from "@/services/api";

const ACTIVE: YouTubeJob["status"][] = ["queued", "uploading"];
const fmtDuration = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

interface Props {
  projectId: string;
  /** The parts picked on the Export page; empty means all. */
  segmentIds: string[];
  disabled?: boolean;
  /** Save the cut before making files (the Export page's flush). */
  beforeRender?: () => Promise<void>;
}

/** The page address without the sign-in result, to come back to. */
function returnAddress(): string {
  const u = new URL(window.location.href);
  u.searchParams.delete("youtube");
  u.searchParams.delete("youtubeError");
  return u.toString();
}

export function YouTubePublishButton({ projectId, segmentIds, disabled, beforeRender }: Props) {
  // Back from Google: open with the result
  const [returned, setReturned] = useState<{ result: string; error: string | null } | null>(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("youtube");
    return result ? { result, error: params.get("youtubeError") } : null;
  });
  const [open, setOpen] = useState(() => returned !== null);

  // ...and take the result out of the address so a reload doesn't reopen it
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("youtube")) window.history.replaceState(null, "", returnAddress());
  }, []);

  return (
    <>
      <Button variant="outline" size="sm" className="w-full sm:w-auto" disabled={disabled} onClick={() => setOpen(true)}>
        <Youtube className="h-4 w-4 mr-2" />
        Publish to YouTube
      </Button>
      {open && (
        <YouTubePublishDialog
          projectId={projectId}
          segmentIds={segmentIds}
          beforeRender={beforeRender}
          returned={returned}
          onClose={() => {
            setOpen(false);
            setReturned(null);
          }}
        />
      )}
    </>
  );
}

function YouTubePublishDialog({
  projectId,
  segmentIds,
  beforeRender,
  returned,
  onClose,
}: {
  projectId: string;
  segmentIds: string[];
  beforeRender?: () => Promise<void>;
  returned: { result: string; error: string | null } | null;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<YouTubeProjectStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(
    returned?.result === "error" ? returned.error || "Google sent back an error, so nothing was uploaded." : null,
  );

  const refresh = useCallback(async () => {
    try {
      setStatus(await getYouTubeStatus(projectId));
      setLoadError(null);
    } catch (err) {
      setLoadError(youtubeError(err));
    }
  }, [projectId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const running = Boolean(status?.job && ACTIVE.includes(status.job.status) && !status.job.stalled);
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => void refresh(), 4000);
    return () => window.clearInterval(t);
  }, [running, refresh]);

  const chosen = useMemo(() => {
    if (!status) return [];
    const wanted = new Set(segmentIds);
    return status.scenes.filter((s) => wanted.size === 0 || wanted.has(s.segmentId));
  }, [status, segmentIds]);
  // A vertical cut goes up as Shorts: parts past 3:00 are held back until trimmed
  const tooLong = useMemo(
    () => (status?.vertical ? chosen.filter((s) => s.duration > SHORTS_MAX_SEC + 0.05) : []),
    [status?.vertical, chosen],
  );
  const publishable = chosen.filter((s) => !tooLong.includes(s));
  const needsRender = publishable.filter((s) => !s.current);
  const regular = publishable.filter((s) => !s.isShort);
  const dispatch = useDispatch();
  const editorSegments = useSelector((st: RootState) => st.editor.segments);
  const words = useSelector((st: RootState) => st.editor.sourceWords);
  const trims = useMemo(
    () =>
      new Map(
        tooLong.map((s) => {
          const seg = editorSegments.find((e) => e.id === s.segmentId);
          const intro = seg ? Math.max(0, s.duration - (seg.endTime - seg.startTime)) : 0;
          return [s.segmentId, seg ? shortsTrimEnd(seg, words, intro) : null] as const;
        }),
      ),
    [tooLong, editorSegments, words],
  );
  const [trimmed, setTrimmed] = useState<string[]>([]);
  // YouTube Shorts makes its own files (its own caption rules), apart from the Export page's
  const captionSettings = useSelector((st: RootState) => st.editor.captionSettings);
  const globalFraming = useSelector((st: RootState) => st.editor.globalFraming);
  const [shortsJob, setShortsJob] = useState<{ jobId: string; progress: number } | null>(null);
  const makeShorts = async () => {
    setBusy("shorts");
    setActionError(null);
    try {
      await beforeRender?.();
      const ids = needsRender.map((s) => s.segmentId);
      const r = await startRender(projectId, {
        outputFormat: "mp4",
        quality: "standard",
        segmentIds: ids,
        captionSettings,
        segments: editorSegments.filter((e) => ids.includes(e.id)),
        globalFraming,
        target: "youtube_shorts",
      });
      setShortsJob({ jobId: r.jobId, progress: 0 });
    } catch (err) {
      const e = err as { response?: { status?: number; data?: { error?: string } } };
      setActionError(
        e.response?.status === 409
          ? "An export is running for this cut. When it finishes, make the Shorts versions."
          : e.response?.data?.error ?? "Couldn't start the Shorts versions. Try again.",
      );
    } finally {
      setBusy(null);
    }
  };
  useEffect(() => {
    if (!shortsJob) return;
    const t = window.setInterval(async () => {
      try {
        const r = await getRenderStatus(shortsJob.jobId);
        if (r.status === "completed" || r.status === "failed") {
          setShortsJob(null);
          if (r.status === "failed") setActionError(r.error ?? "Some Shorts versions didn't render. Try again.");
          await refresh();
        } else setShortsJob((j) => (j ? { ...j, progress: Math.round(Number(r.progress ?? 0)) } : j));
      } catch {
        /* keep polling */
      }
    }, 5000);
    return () => window.clearInterval(t);
  }, [shortsJob, refresh]);
  const trim = (segmentId: string) => {
    const seg = editorSegments.find((e) => e.id === segmentId);
    const end = trims.get(segmentId);
    if (!seg || end == null) return;
    dispatch(updateSegmentTime({ id: seg.id, start: seg.startTime, end }));
    dispatch(finalizeSegmentEdit());
    setTrimmed((t) => [...t, segmentId]);
  };

  const signIn = async (kind: "publish" | "resume") => {
    setBusy(kind);
    setActionError(null);
    try {
      window.location.href =
        kind === "publish"
          ? await startYouTubePublish(projectId, { segmentIds: publishable.map((s) => s.segmentId), returnTo: returnAddress() })
          : await resumeYouTubePublish(projectId, returnAddress());
    } catch (err) {
      setActionError(youtubeError(err));
      setBusy(null);
    }
  };

  const cancel = async () => {
    setBusy("cancel");
    try {
      await cancelYouTubePublish(projectId);
      await refresh();
    } catch (err) {
      setActionError(youtubeError(err));
    } finally {
      setBusy(null);
    }
  };

  const job = status?.job ?? null;
  // An upload from this visit, one still going, or one that didn't finish: show its progress
  const showJob = Boolean(job && (returned?.result === "publishing" || job.status !== "completed"));
  const jobRunning = Boolean(job && showJob && ACTIVE.includes(job.status) && !job.stalled);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Publish to YouTube Shorts</DialogTitle>
          <DialogDescription>
            A separate export from the Export page, with its own files and YouTube's own rules. Your Export page files stay exactly as they are.
          </DialogDescription>
        </DialogHeader>
        <section className="rounded-md border border-border bg-muted/40 p-3 text-xs">
          <p className="font-medium text-foreground">YouTube Shorts rules</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-muted-foreground">
            <li>Vertical, up to 3:00 per part (intro included). Longer parts are held back until trimmed.</li>
            <li>Captions burned in and placed higher and to the left, clear of YouTube's side buttons and the title. No caption tracks are uploaded.</li>
            <li>Titles "Ep N: Hook | Title", a description per episode, the series' three hashtags and one tag set.</li>
            <li>Uploaded unlisted, in order, into one playlist. In YouTube Studio, set each related video to the next episode, then make the Shorts and the playlist public.</li>
          </ul>
        </section>

        {!status && !loadError && (
          <div className="flex items-center gap-2 py-8 justify-center text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Checking the parts…
          </div>
        )}
        {loadError && <Notice tone="error">{loadError}</Notice>}
        {status && !status.configured && (
          <Notice tone="warn">YouTube isn't set up for this environment yet: the Google sign-in needs its OAuth client added in AWS.</Notice>
        )}

        {status?.configured && (
          <div className="space-y-4 text-sm">
            {actionError && <Notice tone="error">{actionError}</Notice>}

            {job && showJob ? (
              <JobProgress job={job} busy={busy} onResume={() => void signIn("resume")} onCancel={() => void cancel()} />
            ) : (
              <section className="space-y-2">
                <p className="font-medium">
                  {publishable.length} part{publishable.length === 1 ? "" : "s"}
                  {regular.length === 0 ? ", as Shorts" : regular.length === publishable.length ? ", as regular videos" : ""}
                </p>
                {tooLong.length > 0 && (
                  <Notice tone="warn">
                    <p>
                      YouTube Shorts can be up to 3:00, so {tooLong.length === 1 ? "this part is" : "these parts are"} held back. Trim{" "}
                      {tooLong.length === 1 ? "it" : "them"} to fit, and the Shorts version is made here.
                    </p>
                    <ul className="mt-2 space-y-1.5">
                      {tooLong.map((s) => {
                        const end = trims.get(s.segmentId);
                        const seg = editorSegments.find((e) => e.id === s.segmentId);
                        const fitted = end != null && seg ? s.duration - (seg.endTime - end) : null;
                        return (
                          <li key={s.segmentId} className="flex items-center justify-between gap-2">
                            <span>
                              Part {s.part}: {fmtDuration(s.duration)}
                            </span>
                            {trimmed.includes(s.segmentId) ? (
                              <span className="text-xs">Trimmed.</span>
                            ) : end != null && fitted != null ? (
                              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => trim(s.segmentId)}>
                                Trim to {fmtDuration(fitted)}
                              </Button>
                            ) : (
                              <span className="text-xs">Trim it in Studio</span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </Notice>
                )}
                {needsRender.length > 0 && (
                  <Notice tone="warn">
                    <p>
                      {needsRender.length} part{needsRender.length === 1 ? " needs its" : "s need their"} Shorts version (new, or changed since it was made).
                    </p>
                    {shortsJob ? (
                      <p className="mt-1.5 flex items-center gap-1.5 text-xs">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Making Shorts versions… {shortsJob.progress}%
                      </p>
                    ) : (
                      <Button size="sm" variant="outline" className="mt-2 h-7 text-xs" disabled={busy !== null} onClick={() => void makeShorts()}>
                        {busy === "shorts" ? "Starting…" : `Make ${needsRender.length === 1 ? "the Shorts version" : `${needsRender.length} Shorts versions`}`}
                      </Button>
                    )}
                  </Notice>
                )}
                {regular.length > 0 && regular.length < chosen.length && (
                  <Notice tone="info">
                    {regular.map((s) => `Part ${s.part} (${fmtDuration(s.duration)})`).join(", ")} {regular.length === 1 ? "runs" : "run"} past 3:00, so YouTube treats{" "}
                    {regular.length === 1 ? "it" : "them"} as regular videos, not Shorts.
                  </Notice>
                )}
                {publishable.some((s) => s.youtubeTitle) && (
                  <ol className="space-y-1 rounded-md border border-border p-2.5 text-xs">
                    {publishable.map((s) => (
                      <li key={s.segmentId} className="truncate" title={s.youtubeTitle ?? s.title}>
                        {s.youtubeTitle ?? s.title}
                      </li>
                    ))}
                  </ol>
                )}
                <p className="text-xs text-muted-foreground">
                  {status.captionsBurnedIn
                    ? "Captions are burned into the video; no separate caption tracks are uploaded."
                    : "Captions are off for this cut, and no caption tracks are uploaded."}{" "}
                  Qlio keeps no access to the channel after the upload.
                </p>
              </section>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          {status?.configured && !jobRunning && (
            <Button onClick={() => void signIn("publish")} disabled={busy !== null || publishable.length === 0 || needsRender.length > 0}>
              {busy === "publish" ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Youtube className="h-4 w-4 mr-2" />}
              {job && showJob ? "Publish again" : `Sign in and publish ${publishable.length} part${publishable.length === 1 ? "" : "s"}`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function JobProgress({ job, busy, onResume, onCancel }: { job: YouTubeJob; busy: string | null; onResume: () => void; onCancel: () => void }) {
  const active = ACTIVE.includes(job.status) && !job.stalled;
  const canResume =
    job.uploaded < job.total && (job.stalled || ["waiting_quota", "needs_signin", "failed", "completed_with_errors", "cancelled"].includes(job.status));
  const heading = job.stalled
    ? "The upload stopped partway"
    : {
        queued: "Starting…",
        uploading: `Uploading to ${job.channelTitle}: ${job.uploaded} of ${job.total}`,
        waiting_quota: "Paused at YouTube's daily limit",
        needs_signin: "Sign in again to finish",
        completed: `Published ${job.uploaded} part${job.uploaded === 1 ? "" : "s"} to ${job.channelTitle}`,
        completed_with_errors: `Published ${job.uploaded} of ${job.total}`,
        failed: "The upload stopped",
        cancelled: "Cancelled",
      }[job.status];
  return (
    <section className="space-y-3 rounded-md border border-border p-3">
      <p className="font-medium">{heading}</p>
      {job.message && <p className="text-xs text-muted-foreground">{job.message}</p>}
      <ul className="space-y-1 max-h-60 overflow-y-auto">
        {job.scenes.map((s) => (
          <li key={s.segmentId} className="flex items-start gap-2 text-xs">
            <span className="mt-0.5">
              {s.status === "uploaded" ? (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
              ) : s.status === "failed" ? (
                <XCircle className="h-3.5 w-3.5 text-destructive" />
              ) : s.status === "uploading" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <span className="block h-3.5 w-3.5 rounded-full border border-border" />
              )}
            </span>
            <span className="flex-1 min-w-0">
              <span className="block truncate">
                Part {s.part}: {s.title}
              </span>
              {s.thumbnail === "skipped" && <span className="block text-muted-foreground">{s.thumbnailNote}</span>}
              {s.error && <span className="block text-destructive">{s.error}</span>}
            </span>
            {s.url && (
              <a href={s.url} target="_blank" rel="noreferrer" className="shrink-0 inline-flex items-center gap-1 hover:underline">
                Open <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {active && (
          <Button size="sm" variant="outline" onClick={onCancel} disabled={busy !== null}>
            {busy === "cancel" && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            Cancel
          </Button>
        )}
        {canResume && (
          <Button size="sm" onClick={onResume} disabled={busy !== null}>
            {busy === "resume" && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            Sign in and finish
          </Button>
        )}
      </div>
    </section>
  );
}

function Notice({ tone, children }: { tone: "warn" | "error" | "info"; children: React.ReactNode }) {
  const styles = {
    warn: "border-amber-500/40 bg-amber-500/10",
    error: "border-destructive/40 bg-destructive/10",
    info: "border-border bg-muted/40",
  }[tone];
  const Icon = tone === "error" ? XCircle : AlertTriangle;
  return (
    <div className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${styles}`}>
      {tone !== "info" && <Icon className="h-3.5 w-3.5 mt-0.5 shrink-0" />}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
