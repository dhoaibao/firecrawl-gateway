export const DEFAULT_ROUTE_MODE = "cloud-first" as const;

export const ROUTE_MODES = [
  { value: "self-hosted-first" as const, label: "Local first (fallback to Cloud)" },
  { value: "self-hosted-only" as const, label: "Local only" },
  { value: "cloud-first" as const, label: "Cloud first (fallback to Local)" },
  { value: "cloud-only" as const, label: "Cloud only" },
  { value: "hybrid" as const, label: "Hybrid (Cloud keys, then Local, then fallback keys)" },
] as const;

export type RouteMode = (typeof ROUTE_MODES)[number]["value"];

// The API and the audit log keep `self-hosted` for the Firecrawl Local backend; only what is
// shown says Local. A value without a label is shown as it is.
const ROUTE_MODE_LABELS = new Map<string, string>([
  ["self-hosted-first", "Local first"],
  ["self-hosted-only", "Local only"],
  ["cloud-first", "Cloud first"],
  ["cloud-only", "Cloud only"],
  ["hybrid", "Hybrid"],
]);
const BACKEND_LABELS = new Map<string, string>([
  ["self-hosted", "Local"],
  ["cloud", "Cloud"],
]);

export function routeModeLabel(mode: string): string {
  return ROUTE_MODE_LABELS.get(mode) ?? mode;
}

export function backendLabel(backend: string): string {
  return BACKEND_LABELS.get(backend) ?? backend;
}
