import { useEffect, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { CATEGORY_NAMES } from "@/lib/assetCategory";
import { titleRoot } from "@/lib/titleGroups";
import type { Asset } from "@/store/assetsSlice";

const stripExt = (t: string) => t.replace(/\.(mp4|mov|m4v|mkv|webm)$/i, "").trim();

/**
 * Join a title under another one: its verticals then live in that title's
 * group on the home page. Nothing about the video changes.
 */
export function JoinDialog({
  title,
  assets,
  onClose,
  onJoin,
}: {
  title: Asset | null;
  assets: Asset[];
  onClose: () => void;
  onJoin: (child: Asset, parent: Asset) => Promise<void>;
}) {
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setFilter("");
    setError(null);
  }, [title]);

  const byId = new Map(assets.map((a) => [a.id, a]));
  const label = (a: Asset) => stripExt(a.title || a.originalName || "Untitled");
  const q = filter.trim().toLowerCase();
  // Top-level titles only (groups stay one level deep), never itself or its own group
  const choices = title
    ? assets
        .filter((a) => a.id !== title.id && titleRoot(a, byId) === a.id && titleRoot(a, byId) !== title.id)
        .filter((a) => !q || `${a.title} ${a.series ?? ""}`.toLowerCase().includes(q))
        .sort((a, b) => label(a).localeCompare(label(b)))
    : [];

  const choose = async (parent: Asset) => {
    if (!title) return;
    setSaving(parent.id);
    setError(null);
    try {
      await onJoin(title, parent);
      onClose();
    } catch {
      setError("Couldn't join those titles. Try again.");
    } finally {
      setSaving(null);
    }
  };

  return (
    <Dialog open={!!title} onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-[480px] max-h-[80vh] flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle className="pr-8">Join “{title ? label(title) : ""}” under…</DialogTitle>
          <DialogDescription>Its verticals will show up in that title’s group on the home page.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Find a title"
            className="pl-8"
            aria-label="Find a title"
          />
        </div>
        <div className="min-h-[160px] overflow-y-auto rounded-md border border-border">
          {choices.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">{q ? "No titles match." : "No other titles yet."}</p>
          ) : (
            choices.map((a) => (
              <button
                key={a.id}
                type="button"
                disabled={!!saving}
                onClick={() => choose(a)}
                className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none disabled:opacity-60"
              >
                <span className="min-w-0 flex-1 truncate">{label(a)}</span>
                {saving === a.id ? (
                  <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                ) : (
                  a.category && <span className="shrink-0 text-xs text-muted-foreground">{CATEGORY_NAMES[a.category]}</span>
                )}
              </button>
            ))
          )}
        </div>
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
