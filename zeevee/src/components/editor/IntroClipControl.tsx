/**
 * The cut's intro clip: a video that plays before every part (or only the
 * first), rendered into each exported file. Changing it marks the affected
 * parts for export again.
 */
import { useRef, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Clapperboard, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { RootState } from "@/store/store";
import { setIntroClip } from "@/store/editorSlice";
import { INTRO_MAX_SECONDS, type IntroPlacement } from "@/lib/introClip";
import { removeIntroClip, setIntroClipOn, uploadIntroClip } from "@/services/api";

/** Reads a video file's length in the browser. */
function videoDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () => {
      const d = v.duration;
      URL.revokeObjectURL(url);
      if (Number.isFinite(d) && d > 0) resolve(d);
      else reject(new Error("Couldn't read the clip's length"));
    };
    v.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That file isn't a video this browser can read"));
    };
    v.src = url;
  });
}

const errorText = (err: unknown) =>
  (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? (err instanceof Error ? err.message : "Something went wrong");

export function IntroClipControl({ projectId, disabled }: { projectId: string; disabled?: boolean }) {
  const dispatch = useDispatch();
  const clip = useSelector((state: RootState) => state.editor.introClip);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [placement, setPlacement] = useState<IntroPlacement>(clip?.placement ?? "every");

  const pick = async (file: File) => {
    setError(null);
    try {
      const durationSec = await videoDuration(file);
      if (durationSec > INTRO_MAX_SECONDS + 0.5) {
        setError(`That clip runs ${Math.round(durationSec)} seconds. Use one of ${INTRO_MAX_SECONDS} seconds or less.`);
        return;
      }
      setBusy("upload");
      setProgress(0);
      const saved = await uploadIntroClip(projectId, file, { durationSec, placement }, setProgress);
      dispatch(setIntroClip(saved));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const changePlacement = async (p: IntroPlacement) => {
    setPlacement(p);
    if (!clip || clip.placement === p) return;
    setBusy("placement");
    setError(null);
    try {
      dispatch(setIntroClip(await setIntroClipOn(projectId, { key: clip.key, name: clip.name, durationSec: clip.durationSec, placement: p })));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy("remove");
    setError(null);
    try {
      await removeIntroClip(projectId);
      dispatch(setIntroClip(null));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="shrink-0 rounded-lg border border-border bg-card px-4 py-3 text-sm space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <Clapperboard className="h-4 w-4 text-muted-foreground" />
        <span className="font-medium">Intro clip</span>
        {clip ? (
          <span className="text-muted-foreground truncate max-w-[16rem]" title={clip.name}>
            {clip.name} ({Math.round(clip.durationSec)} s)
          </span>
        ) : (
          <span className="text-muted-foreground">None. Add a video to play before the parts.</span>
        )}
        <div className="flex gap-1 ml-auto">
          {(
            [
              ["every", "Before every part"],
              ["first", "Before Part 1 only"],
            ] as const
          ).map(([v, label]) => (
            <Button
              key={v}
              type="button"
              size="sm"
              variant={(clip?.placement ?? placement) === v ? "default" : "outline"}
              disabled={disabled || busy !== null}
              onClick={() => void changePlacement(v)}
            >
              {label}
            </Button>
          ))}
        </div>
        <input
          ref={input}
          type="file"
          accept="video/mp4,video/quicktime,video/webm"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void pick(f);
          }}
        />
        <Button type="button" size="sm" variant="outline" disabled={disabled || busy !== null} onClick={() => input.current?.click()}>
          {busy === "upload" ? (
            <>
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              Uploading {Math.round(progress * 100)}%
            </>
          ) : clip ? (
            "Replace"
          ) : (
            "Add clip"
          )}
        </Button>
        {clip && (
          <Button type="button" size="sm" variant="ghost" disabled={disabled || busy !== null} onClick={() => void remove()} aria-label="Remove the intro clip">
            {busy === "remove" ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
          </Button>
        )}
      </div>
      {clip && <p className="text-xs text-muted-foreground">It's rendered into each exported part. Parts exported before it was added show as out of date.</p>}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
