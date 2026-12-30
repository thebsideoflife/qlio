import type { RunbookScope } from "@/services/api";

/** "Qlio Cut Runbook v3 + Reality v1" */
export function stampLabelOf(stamp: Array<{ name: string; version: number }>): string {
  return stamp.map((s) => `${s.name} v${s.version}`).join(" + ") || "the built-in defaults";
}

export function scopeLabelOf(scope: RunbookScope): string {
  if (scope.kind === "global") return "Every title";
  if (scope.kind === "category") return `${scope.value[0].toUpperCase()}${scope.value.slice(1)} titles`;
  if (scope.kind === "series") return "Every episode of a series";
  return "One title";
}
