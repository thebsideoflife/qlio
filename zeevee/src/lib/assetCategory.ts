/**
 * Home-page grouping for a title (asset). Mirrors
 * backend/src/utils/assetCategory.ts.
 */
export const ASSET_CATEGORIES = ["movie", "sports", "tv", "documentary", "social"] as const;
export type AssetCategory = (typeof ASSET_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<AssetCategory, string> = {
  movie: "Movies",
  sports: "Sports",
  tv: "TV",
  documentary: "Documentaries",
  social: "Social",
};

/** Singular, for pickers ("Movie", "Documentary"). */
export const CATEGORY_NAMES: Record<AssetCategory, string> = {
  movie: "Movie",
  sports: "Sports",
  tv: "TV",
  documentary: "Documentary",
  social: "Social",
};

export function isAssetCategory(value: unknown): value is AssetCategory {
  return typeof value === "string" && (ASSET_CATEGORIES as readonly string[]).includes(value);
}
