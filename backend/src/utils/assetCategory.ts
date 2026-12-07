/**
 * Home-page grouping for a title (asset). Mirrored in
 * zeevee/src/lib/assetCategory.ts.
 */
export const ASSET_CATEGORIES = ["movie", "sports", "tv", "documentary", "social"] as const;
export type AssetCategory = (typeof ASSET_CATEGORIES)[number];

export function normalizeAssetCategory(value: unknown): AssetCategory | null {
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (ASSET_CATEGORIES as readonly string[]).includes(v) ? (v as AssetCategory) : null;
}
