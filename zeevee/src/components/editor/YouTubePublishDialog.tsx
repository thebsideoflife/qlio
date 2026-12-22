/**
 * Publish to YouTube: connect a channel, pick how the series goes up, and
 * watch each scene upload. It sends the scenes as last rendered for export,
 * so it asks for an export first when a scene changed since.
 *
 * No caption tracks are sent: captions appear on YouTube only when they're
 * burned into the render (the project's caption setting).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, XCircle, Youtube } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  cancelYouTubePublish,
  connectYouTube,
  disconnectYouTube,
  getYouTubeStatus,
  publishToYouTube,
  resumeYouTubePublish,
  youtubeError,
  type YouTubeJob,
  type YouTubePrivacy,
  type YouTubeProjectStatus,
  type YouTubePublishOptions,
} from "@/services/api";

const ACTIVE: YouTubeJob["status"][] = ["queued", "uploading"];

function localInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const fmtDuration = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

interface Props {
  projectId: string;
  /** The scenes picked on the Export page, in any order; empty means all. */
  segmentIds: string[];
  disabled?: boolean;
}

export function YouTubePublishButton({ projectId, segmentIds, disabled }: Props) {
  // Back from Google's consent screen: open with the result
  const [returned, setReturned] = useState<{ result: string; error: string | null } | null>(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("youtube");
    return result ? { result, error: params.get("youtubeError") } : null;
  });
  const [open, setOpen] = useState(() => returned !== null);

  // ...and take the result out of the address so a reload doesn't reopen it
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("youtube")) return;
    params.delete("youtube");
    params.delete("youtubeError");
    const q = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${q ? `?${q}` : ""}${window.location.hash}`);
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
  returned,
  onClose,
}: {
  projectId: string;
  segmentIds: string[];
  returned: { result: string; error: string | null } | null;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<YouTubeProjectStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(
    returned?.result === "error" ? `Couldn't connect the channel: ${returned.error || "Google sent back an error."}` : null,
  );
  const [showForm, setShowForm] = useState(false);

  // Options
  const [channelId, setChannelId] = useState("");
  const [privacy, setPrivacy] = useState<YouTubePrivacy>("private");
  const [scheduled, setScheduled] = useState(false);
  const [startAt, setStartAt] = useState(() => localInputValue(new Date(Date.now() + 24 * 3600 * 1000)));
  const [intervalHours, setIntervalHours] = useState(24);
  const [playlistOn, setPlaylistOn] = useState(true);
  const [playlistTitle, setPlaylistTitle] = useState("");
  const [titleStyle, setTitleStyle] = useState<YouTubePublishOptions["titleStyle"]>("series");
  const [madeForKids, setMadeForKids] = useState<boolean | null>(null);
  const [categoryId, setCategoryId] = useState("1");

  const refresh = useCallback(async () => {
    try {
      const s = await getYouTubeStatus(projectId);
      setStatus(s);
      setLoadError(null);
      return s;
    } catch (err) {
      setLoadError(youtubeError(err));
      return null;
    }
  }, [projectId]);

  useEffect(() => {
    void refresh().then((s) => {
      if (!s) return;
      setChannelId((c) => c || s.channels[0]?.channelId || "");
      setPlaylistTitle((t) => t || s.series);
      setShowForm(!s.job || !ACTIVE.includes(s.job.status));
    });
  }, [refresh]);

  // Follow a running job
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
  const needsRender = chosen.filter((s) => !s.current);
  const regular = chosen.filter((s) => !s.isShort);

  const connect = async () => {
    setBusy("connect");
    setActionError(null);
    try {
      window.location.href = await connectYouTube(window.location.href);
    } catch (err) {
      setActionError(youtubeError(err));
      setBusy(null);
    }
  };

  const disconnect = async (id: string) => {
    setBusy("disconnect");
    try {
      await disconnectYouTube(id);
      const s = await refresh();
      setChannelId(s?.channels[0]?.channelId ?? "");
    } catch (err) {
      setActionError(youtubeError(err));
    } finally {
      setBusy(null);
    }
  };

  const publish = async () => {
    if (madeForKids === null) {
      setActionError("Say whether the series is made for kids. YouTube requires it.");
      return;
    }
    setBusy("publish");
    setActionError(null);
    try {
      const options: YouTubePublishOptions = {
        privacy: scheduled ? "public" : privacy,
        schedule: scheduled ? { mode: "scheduled", startAt: new Date(startAt).toISOString(), intervalHours } : { mode: "now" },
        playlist: playlistOn && playlistTitle.trim() ? { mode: "create", title: playlistTitle.trim() } : { mode: "none" },
        madeForKids,
        categoryId,
        titleStyle,
      };
      await publishToYouTube(projectId, { channelId, segmentIds: chosen.map((s) => s.segmentId), options });
      setShowForm(false);
      await refresh();
    } catch (err) {
      setActionError(youtubeError(err));
    } finally {
      setBusy(null);
    }
  };

  const act = async (name: "resume" | "cancel") => {
    setBusy(name);
    setActionError(null);
    try {
      await (name === "resume" ? resumeYouTubePublish(projectId) : cancelYouTubePublish(projectId));
      await refresh();
    } catch (err) {
      setActionError(youtubeError(err));
    } finally {
      setBusy(null);
    }
  };

  const job = status?.job ?? null;
  const channel = status?.channels.find((c) => c.channelId === channelId);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Publish to YouTube</DialogTitle>
          <DialogDescription>
            Uploads the scenes as exported, one video per scene, in story order.
          </DialogDescription>
        </DialogHeader>

        {!status && !loadError && (
          <div className="flex items-center gap-2 py-8 justify-center text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Checking the scenes…
          </div>
        )}
        {loadError && <Notice tone="error">{loadError}</Notice>}

        {status && !status.configured && (
          <Notice tone="warn">
            YouTube isn't set up for this environment yet. Add the Google OAuth client to the youtube-oauth secret in AWS, then try again.
          </Notice>
        )}

        {status?.configured && (
          <div className="space-y-5 text-sm">
            {returned?.result === "connected" && channel && <Notice tone="ok">Connected {channel.title}.</Notice>}
            {actionError && <Notice tone="error">{actionError}</Notice>}

            {/* Channel */}
            <section className="space-y-2">
              <Label>Channel</Label>
              {status.channels.length === 0 ? (
                <div className="flex items-center justify-between gap-3 rounded-md border border-dashed border-border px-3 py-3">
                  <span className="text-muted-foreground">No channel connected.</span>
                  <Button size="sm" onClick={() => void connect()} disabled={busy !== null}>
                    {busy === "connect" && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                    Connect a channel
                  </Button>
                </div>
              ) : (
                <div className="space-y-2">
                  {status.channels.map((c) => (
                    <label
                      key={c.channelId}
                      className={`flex items-center gap-3 rounded-md border px-3 py-2 cursor-pointer ${c.channelId === channelId ? "border-primary bg-primary/5" : "border-border"}`}
                    >
                      <input type="radio" name="yt-channel" className="sr-only" checked={c.channelId === channelId} onChange={() => setChannelId(c.channelId)} />
                      {c.thumbnailUrl ? <img src={c.thumbnailUrl} alt="" className="h-7 w-7 rounded-full" /> : <Youtube className="h-5 w-5" />}
                      <span className="flex-1 font-medium">{c.title}</span>
                      <button
                        type="button"
                        className="text-xs text-muted-foreground hover:text-foreground underline-offset-2 hover:underline"
                        onClick={(e) => {
                          e.preventDefault();
                          void disconnect(c.channelId);
                        }}
                        disabled={busy !== null}
                      >
                        Disconnect
                      </button>
                    </label>
                  ))}
                  <button type="button" className="text-xs text-muted-foreground hover:text-foreground hover:underline" onClick={() => void connect()} disabled={busy !== null}>
                    Connect another channel
                  </button>
                </div>
              )}
            </section>

            {job && !showForm && <JobProgress job={job} busy={busy} onResume={() => void act("resume")} onCancel={() => void act("cancel")} onNew={() => setShowForm(true)} />}

            {showForm && status.channels.length > 0 && (
              <>
                {/* Readiness */}
                <section className="space-y-2">
                  <Label>
                    {chosen.length} scene{chosen.length === 1 ? "" : "s"}
                    {regular.length === 0 ? ", all as Shorts" : regular.length === chosen.length ? ", as regular videos" : ""}
                  </Label>
                  {needsRender.length > 0 && (
                    <Notice tone="warn">
                      {needsRender.length} scene{needsRender.length === 1 ? " has" : "s have"} changed since the last export. Export again, then publish.
                    </Notice>
                  )}
                  {regular.length > 0 && regular.length < chosen.length && (
                    <Notice tone="info">
                      {regular.map((s) => `Part ${s.part} (${fmtDuration(s.duration)})`).join(", ")} {regular.length === 1 ? "runs" : "run"} past 3:00, so YouTube treats {regular.length === 1 ? "it" : "them"} as regular videos, not Shorts.
                    </Notice>
                  )}
                  {!status.vertical && <Notice tone="info">This cut isn't vertical, so the scenes go up as regular videos.</Notice>}
                  <p className="text-xs text-muted-foreground">
                    {status.captionsBurnedIn
                      ? "Captions are burned into the video. No separate caption tracks are uploaded."
                      : "Captions are off for this cut, and no caption tracks are uploaded."}
                  </p>
                </section>

                {/* Visibility and schedule */}
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="yt-schedule">Release one scene at a time</Label>
                    <Switch id="yt-schedule" checked={scheduled} onCheckedChange={setScheduled} />
                  </div>
                  {scheduled ? (
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label htmlFor="yt-start" className="text-xs text-muted-foreground">Part 1 goes public</Label>
                        <Input id="yt-start" type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="yt-interval" className="text-xs text-muted-foreground">Then one every (hours)</Label>
                        <Input id="yt-interval" type="number" min={1} max={720} value={intervalHours} onChange={(e) => setIntervalHours(Math.max(1, Math.min(720, Number(e.target.value) || 1)))} />
                      </div>
                      <p className="col-span-2 text-xs text-muted-foreground">Each scene uploads now as private and YouTube makes it public at its time.</p>
                    </div>
                  ) : (
                    <div className="flex gap-2">
                      {(["private", "unlisted", "public"] as const).map((p) => (
                        <Button key={p} type="button" size="sm" variant={privacy === p ? "default" : "outline"} onClick={() => setPrivacy(p)} className="capitalize">
                          {p}
                        </Button>
                      ))}
                    </div>
                  )}
                </section>

                {/* Titles and playlist */}
                <section className="space-y-2">
                  <Label>Video titles</Label>
                  <div className="flex flex-wrap gap-2">
                    {(
                      [
                        ["series", "Scene | Series, Part 1"],
                        ["scene", "Scene title only"],
                        ["search", "Search title"],
                      ] as const
                    ).map(([v, label]) => (
                      <Button key={v} type="button" size="sm" variant={titleStyle === v ? "default" : "outline"} onClick={() => setTitleStyle(v)}>
                        {label}
                      </Button>
                    ))}
                  </div>
                  <div className="flex items-center justify-between pt-2">
                    <Label htmlFor="yt-playlist">Put the series in a new playlist</Label>
                    <Switch id="yt-playlist" checked={playlistOn} onCheckedChange={setPlaylistOn} />
                  </div>
                  {playlistOn && <Input value={playlistTitle} onChange={(e) => setPlaylistTitle(e.target.value)} placeholder="Playlist name" maxLength={150} />}
                </section>

                {/* Audience and category */}
                <section className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label>Made for kids?</Label>
                    <div className="flex gap-2">
                      <Button type="button" size="sm" variant={madeForKids === false ? "default" : "outline"} onClick={() => setMadeForKids(false)}>No</Button>
                      <Button type="button" size="sm" variant={madeForKids === true ? "default" : "outline"} onClick={() => setMadeForKids(true)}>Yes</Button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="yt-category">Category</Label>
                    <select
                      id="yt-category"
                      value={categoryId}
                      onChange={(e) => setCategoryId(e.target.value)}
                      className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                    >
                      {status.categories.map((c) => (
                        <option key={c.id} value={c.id}>{c.label}</option>
                      ))}
                    </select>
                  </div>
                </section>
              </>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          {showForm && job && <Button variant="ghost" onClick={() => setShowForm(false)}>Back to progress</Button>}
          <Button variant="outline" onClick={onClose}>Close</Button>
          {showForm && status?.configured && status.channels.length > 0 && (
            <Button onClick={() => void publish()} disabled={busy !== null || !channelId || chosen.length === 0 || needsRender.length > 0}>
              {busy === "publish" && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Publish {chosen.length} scene{chosen.length === 1 ? "" : "s"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function JobProgress({ job, busy, onResume, onCancel, onNew }: { job: YouTubeJob; busy: string | null; onResume: () => void; onCancel: () => void; onNew: () => void }) {
  const active = ACTIVE.includes(job.status) && !job.stalled;
  const canResume = job.stalled || job.status === "waiting_quota" || job.status === "failed" || job.status === "completed_with_errors" || job.status === "cancelled";
  const heading = job.stalled
    ? "Publishing stopped partway"
    : {
        queued: "Starting…",
        uploading: `Uploading to ${job.channelTitle}: ${job.uploaded} of ${job.total}`,
        waiting_quota: "Paused at YouTube's daily limit",
        completed: `Published ${job.uploaded} scene${job.uploaded === 1 ? "" : "s"} to ${job.channelTitle}`,
        completed_with_errors: `Published ${job.uploaded} of ${job.total}`,
        failed: "Publishing stopped",
        cancelled: "Cancelled",
      }[job.status];
  return (
    <section className="space-y-3 rounded-md border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium">{heading}</p>
        {job.playlistUrl && (
          <a href={job.playlistUrl} target="_blank" rel="noreferrer" className="text-xs inline-flex items-center gap-1 hover:underline">
            Playlist <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>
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
                {s.isShort ? "" : " (regular video)"}
              </span>
              {s.publishAt && s.status === "uploaded" && <span className="block text-muted-foreground">Goes public {new Date(s.publishAt).toLocaleString()}</span>}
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
        {canResume && job.uploaded < job.total && (
          <Button size="sm" onClick={onResume} disabled={busy !== null}>
            {busy === "resume" && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            Resume
          </Button>
        )}
        {!active && (
          <Button size="sm" variant="outline" onClick={onNew}>
            Publish again
          </Button>
        )}
      </div>
    </section>
  );
}

function Notice({ tone, children }: { tone: "ok" | "warn" | "error" | "info"; children: React.ReactNode }) {
  const styles = {
    ok: "border-emerald-500/40 bg-emerald-500/10",
    warn: "border-amber-500/40 bg-amber-500/10",
    error: "border-destructive/40 bg-destructive/10",
    info: "border-border bg-muted/40",
  }[tone];
  const Icon = tone === "ok" ? CheckCircle2 : tone === "error" ? XCircle : AlertTriangle;
  return (
    <div className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${styles}`}>
      {tone !== "info" && <Icon className="h-3.5 w-3.5 mt-0.5 shrink-0" />}
      <span>{children}</span>
    </div>
  );
}
