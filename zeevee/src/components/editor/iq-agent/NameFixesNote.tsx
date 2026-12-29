/**
 * The cast names Qlio corrected in the transcript ("Louis" → "Luis"), each
 * with an undo, and a way to add a spelling the check missed. A spelling
 * added here holds for every episode of the series.
 */
import { useState } from "react";
import { addNameFix, undoNameFix } from "@/services/api";
import { Button } from "@/components/ui/button";

export function NameFixesNote({
  assetId,
  ready,
  fixes,
  onChanged,
}: {
  assetId: string | null;
  ready: boolean;
  fixes: Array<{ from: string; to: string; count: number }> | undefined;
  onChanged?: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [adding, setAdding] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!assetId || !ready) return null;
  const shown = fixes ?? [];

  const run = async (label: string, call: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await call();
      setChanged(true);
      onChanged?.();
    } catch (err) {
      const e = err as { response?: { data?: { error?: string } } };
      setError(e.response?.data?.error ?? "That didn't save. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const word = /^\p{L}[\p{L}'’-]*$/u;
  const canAdd = word.test(from.trim()) && word.test(to.trim()) && from.trim() !== to.trim();

  return (
    <section className="rounded-lg border border-border bg-card/40 p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Cast name spellings</h3>
        {!adding && (
          <button type="button" onClick={() => setAdding(true)} className="text-brand-700 hover:underline dark:text-brand-300">
            Add a spelling
          </button>
        )}
      </div>
      {shown.length > 0 ? (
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
                onClick={() => void run(f.from, () => undoNameFix(assetId, f.from))}
                className="text-brand-700 hover:underline disabled:opacity-50 dark:text-brand-300"
              >
                {busy === f.from ? "Undoing…" : "Undo"}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-muted-foreground">No misheard names found in the script.</p>
      )}
      {adding && (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canAdd) return;
            void run("add", () => addNameFix(assetId, from.trim(), to.trim())).then(() => {
              setFrom("");
              setTo("");
              setAdding(false);
            });
          }}
        >
          <div className="flex items-center gap-1.5">
            <input
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              placeholder="Heard as (Louis)"
              aria-label="The name as the script spells it"
              className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2"
            />
            <span aria-hidden>→</span>
            <input
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="Spelled (Luis)"
              aria-label="The right spelling"
              className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2"
            />
          </div>
          <p className="text-muted-foreground">Applies to every episode of this series.</p>
          <div className="flex gap-1.5">
            <Button type="submit" size="sm" className="h-7 text-xs" disabled={!canAdd || busy !== null}>
              {busy === "add" ? "Saving…" : "Save spelling"}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && <p className="mt-2 text-red-600">{error}</p>}
      {changed && <p className="mt-2 text-muted-foreground">Saved. Reload the page to see it in the script.</p>}
    </section>
  );
}
