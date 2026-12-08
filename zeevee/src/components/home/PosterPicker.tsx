import { useEffect, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { searchPosterArt, setPosterArt, type PosterResult } from "@/services/api";
import type { Asset } from "@/store/assetsSlice";

/** Search TMDB for a title's poster and pick one (or remove the current one). */
export function PosterPicker({
  asset,
  onClose,
  onChanged,
}: {
  asset: Asset | null;
  onClose: () => void;
  onChanged: (assetId: string, posterUrl: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PosterResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openedFor, setOpenedFor] = useState<string | null>(null);

  const run = async (assetId: string, q?: string) => {
    setSearching(true);
    setError(null);
    try {
      const res = await searchPosterArt(assetId, q);
      setQuery(res.query);
      setResults(res.results);
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response?.status;
      setError(
        status === 503
          ? "Poster search isn't set up yet. Add a TMDB API key in AWS Secrets Manager."
          : "Poster search didn't respond. Try again.",
      );
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  // Search the title's own name when the dialog opens for a new title
  useEffect(() => {
    if (asset && asset.id !== openedFor) {
      setOpenedFor(asset.id);
      setResults(null);
      setQuery("");
      void run(asset.id);
    }
    if (!asset && openedFor) setOpenedFor(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset]);

  const choose = async (url: string | null, tmdbId?: string) => {
    if (!asset) return;
    setSaving(url ?? "remove");
    setError(null);
    try {
      const res = await setPosterArt(asset.id, { posterUrl: url, ...(tmdbId ? { tmdbId } : {}) });
      onChanged(asset.id, res.posterUrl);
      onClose();
    } catch {
      setError("Couldn't save the poster. Try again.");
    } finally {
      setSaving(null);
    }
  };

  return (
    <Dialog open={!!asset} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[760px] max-h-[88vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="pr-8">Poster art for {asset?.series || asset?.title}</DialogTitle>
        </DialogHeader>
        <form
          className="relative"
          onSubmit={(e) => {
            e.preventDefault();
            if (asset) void run(asset.id, query);
          }}
        >
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="New Girl"
            aria-label="Search posters"
            className="pl-9 rounded-full"
          />
        </form>
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        <div className="-mx-1 px-1 overflow-y-auto min-h-[200px]">
          {searching || results === null ? (
            <div className="flex h-48 items-center justify-center text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : results.length === 0 ? (
            !error && (
              <p className="py-10 text-center text-sm text-muted-foreground">
                No posters for “{query}”. Try the show or film's official name.
              </p>
            )
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-3 py-1">
              {results.map((r) => {
                const current = asset?.posterUrl === r.posterUrl;
                return (
                  <button
                    key={`${r.mediaType}-${r.tmdbId}`}
                    type="button"
                    disabled={!!saving}
                    onClick={() => choose(r.posterUrl, `${r.mediaType}/${r.tmdbId}`)}
                    className={cn(
                      "group text-left rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground",
                    )}
                  >
                    <div
                      className={cn(
                        "relative aspect-[2/3] overflow-hidden rounded-lg bg-muted transition-transform group-hover:scale-[1.03]",
                        current && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
                      )}
                    >
                      <img src={r.posterUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
                      {saving === r.posterUrl && (
                        <div className="absolute inset-0 flex items-center justify-center bg-black/50">
                          <Loader2 className="h-5 w-5 animate-spin text-white" />
                        </div>
                      )}
                    </div>
                    <p className="mt-1.5 text-xs font-medium leading-tight line-clamp-2">{r.title}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {r.mediaType === "tv" ? "TV" : "Film"}
                      {r.year ? `, ${r.year}` : ""}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <DialogFooter className="items-center sm:justify-between gap-2">
          <p className="text-[11px] text-muted-foreground">
            Posters from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.
          </p>
          {asset?.posterUrl && (
            <Button variant="ghost" size="sm" disabled={!!saving} onClick={() => choose(null)}>
              Remove poster
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
