/** Where each export keeps its finished files on the project. */
import type { RenderTarget } from "./caption-placement";

export function rendersField(target: RenderTarget | undefined | null): "segmentRenders" | "shortsRenders" {
  return target === "youtube_shorts" ? "shortsRenders" : "segmentRenders";
}
