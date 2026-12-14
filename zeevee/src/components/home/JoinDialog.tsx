import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Loader2, Plus, Search, X as CloseIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { joinTitles } from "@/services/api";
import type { Asset } from "@/store/assetsSlice";

const MAX_TITLES = 12;
const isReady = (a: Asset) => a.status === "READY" || a.status === "completed";
const stripExt = (t: string) => t.replace(/\.(mp4|mov|m4v|mkv|webm)$/i, "").trim();

function defaultJoinName(titles: string[]): string {
  const clean = titles.map(stripExt).filter(Boolean);
  if (clean.length <= 2) return clean.join(" + ");
  return `${clean[0]} + ${clean.length - 1} more`;
}

/**
 * Join titles into one: the title it was opened from comes first; add others,
 * put them in order, name the result. The originals are kept.
 */
export function JoinDialog({
  from,
  assets,
  onClose,
  onJoined,
}: {
  from: Asset | null;
  assets: Asset[];
  onClose: () => void;
  onJoined: (assetId: string) => void;
}) {
  const [order, setOrder] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [filter, setFilter] = useState("");
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!from) return;
    setOrder([from.id]);
    setName("");
    setFilter("");
    setError(null);
  }, [from]);

  const byId = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const chosen = order.map((id) => byId.get(id)).filter((a): a is Asset => !!a);
  const label = (a: Asset) => a.title || a.originalName || "Untitled";
  const candidates = assets
    .filter((a) => isReady(a) && !order.includes(a.id))
    .filter((a) => !filter.trim() || `${label(a)} ${a.series ?? ""}`.toLowerCase().includes(filter.trim().toLowerCase()));
  const placeholder = defaultJoinName(chosen.map(label)) || "Joined title";

  const move = (index: number, delta: number) =>
    setOrder((o) => {
      const next = [...o];
      const [item] = next.splice(index, 1);
      next.splice(index + delta, 0, item);
      return next;
    });

  const join = async () => {
    setJoining(true);
    setError(null);
    try {
      const res = await joinTitles(order, name);
      onJoined(res.assetId);
      onClose();
    } catch (err) {
      const message = (err as { response?: { data?: { error?: string } } }).response?.data?.error;
      setError(message || "Couldn't start the join. Try again.");
    } finally {
      setJoining(false);
    }
  };

  return (
    <Dialog open={!!from} onOpenChange={(o) => !o && !joining && onClose()}>
      <DialogContent className="sm:max-w-[560px] max-h-[88vh] flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>Join titles</DialogTitle>
          <DialogDescription>
            The videos play back to back as one new title. The originals stay as they are.
          </DialogDescription>
        </DialogHeader>

        <ol className="space-y-1.5" aria-label="Order">
          {chosen.map((a, i) => (
            <li key={a.id} className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-2 py-1.5">
              <span className="w-5 text-center text-xs tabular-nums text-muted-foreground">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate text-sm" title={label(a)}>
                {stripExt(label(a))}
              </span>
              <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                aria-label="Move down"
                disabled={i === chosen.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                aria-label={`Remove ${label(a)}`}
                disabled={chosen.length === 1}
                onClick={() => setOrder((o) => o.filter((id) => id !== a.id))}
              >
                <CloseIcon className="h-3.5 w-3.5" />
              </Button>
            </li>
          ))}
        </ol>

        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Find a title to add"
              className="pl-8"
              aria-label="Find a title to add"
            />
          </div>
          <div className="min-h-[120px] max-h-[240px] overflow-y-auto rounded-md border border-border">
            {candidates.length === 0 ? (
              <p className="p-3 text-sm text-muted-foreground">
                {filter.trim() ? "No ready titles match." : "No other ready titles."}
              </p>
            ) : (
              candidates.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  disabled={order.length >= MAX_TITLES}
                  onClick={() => setOrder((o) => [...o, a.id])}
                  className={cn(
                    "flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none",
                    "disabled:cursor-not-allowed disabled:opacity-50",
                  )}
                >
                  <Plus className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{stripExt(label(a))}</span>
                  {a.series && <span className="shrink-0 text-xs text-muted-foreground">{a.series}</span>}
                </button>
              ))
            )}
          </div>
        </div>

        <label className="space-y-1.5 text-sm">
          <span className="font-medium">Name</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={placeholder} maxLength={200} />
        </label>

        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={joining}>
            Cancel
          </Button>
          <Button onClick={join} disabled={order.length < 2 || joining}>
            {joining && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {order.length < 2 ? "Add a title to join" : `Join ${order.length} titles`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
