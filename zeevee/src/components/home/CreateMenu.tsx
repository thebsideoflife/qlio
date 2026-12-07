import { useMemo, useState } from "react";
import { useSelector } from "react-redux";
import { useNavigate } from "react-router-dom";
import { Loader2, Plus, Upload } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import type { RootState } from "@/store/store";
import { createProject } from "@/services/api";
import { getRecentAssets, touchRecentAsset } from "@/components/dashboard/recentAssets";
import { isAssetReady } from "./useLibrary";

/** Header "Create": upload a video, or start a vertical from a ready title. */
export function CreateMenu({ onUpload }: { onUpload: () => void }) {
  const navigate = useNavigate();
  const assets = useSelector((s: RootState) => s.assets.items);
  const [creating, setCreating] = useState<string | null>(null);

  const ready = useMemo(() => {
    const recent = getRecentAssets();
    return assets
      .filter(isAssetReady)
      .sort(
        (a, b) =>
          (recent[b.id] || new Date(b.createdAt).getTime()) -
          (recent[a.id] || new Date(a.createdAt).getTime()),
      );
  }, [assets]);

  const newVertical = async (assetId: string) => {
    setCreating(assetId);
    try {
      const result = await createProject(assetId, {});
      if (result?.projectId) {
        touchRecentAsset(assetId);
        navigate(`/editor/${result.projectId}`);
      }
    } catch (err) {
      console.error("Failed to create vertical:", err);
    } finally {
      setCreating(null);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" className="rounded-full px-4 font-semibold">
          {creating ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Plus className="h-4 w-4 mr-1.5" />}
          Create
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem onSelect={onUpload}>
          <Upload className="h-4 w-4 mr-2" />
          Upload a video
        </DropdownMenuItem>
        {ready.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              New vertical from
            </DropdownMenuLabel>
            <div className="max-h-72 overflow-y-auto">
              {ready.map((a) => (
                <DropdownMenuItem key={a.id} onSelect={() => newVertical(a.id)} disabled={!!creating}>
                  <span className="truncate">
                    {a.series ? (
                      <>
                        {a.series} <span className="text-muted-foreground">{a.title}</span>
                      </>
                    ) : (
                      a.title
                    )}
                  </span>
                </DropdownMenuItem>
              ))}
            </div>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
