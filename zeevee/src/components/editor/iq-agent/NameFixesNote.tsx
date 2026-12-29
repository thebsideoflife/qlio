/**
 * The cast names Qlio corrected in the transcript ("Louis" → "Luis"), each
 * with an undo in case the transcription was right after all.
 */
import { useState } from "react";
import { undoNameFix } from "@/services/api";

export function NameFixesNote({
  assetId,
  fixes,
  onChanged,
}: {
  assetId: string | null;
  fixes: Array<{ from: string; to: string; count: number }> | undefined;
  onChanged?: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [undone, setUndone] = useState<string[]>([]);
  const shown = (fixes ?? []).filter((f) => !undone.includes(f.from));
  if (!assetId || (!shown.length && !undone.length)) return null;

  const undo = async (from: string) => {
    setBusy(from);
    try {
      await undoNameFix(assetId, from);
      setUndone((u) => [...u, from]);
      onChanged?.();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="rounded-lg border border-border bg-card/40 p-3 text-xs">
      <h3 className="text-sm font-medium">Cast names fixed in the script</h3>
      {shown.length > 0 && (
        <ul className="mt-2 space-y-1">
          {shown.map((f) => (
            <li key={f.from} className="flex items-center justify-between gap-2">
              <span>
                <span className="text-muted-foreground line-through">{f.from}</span> → <span className="font-medium">{f.to}</span>{" "}
                <span className="text-muted-foreground">({f.count}×)</span>
              </span>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void undo(f.from)}
                className="text-brand-700 hover:underline disabled:opacity-50 dark:text-brand-300"
              >
                {busy === f.from ? "Undoing…" : "Undo"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {undone.length > 0 && (
        <p className="mt-2 text-muted-foreground">Undone. Reload the page to see the original spelling.</p>
      )}
    </section>
  );
}
