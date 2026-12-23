import type { CloudKeyEntry, SettingsData } from "@/types";

/** Where a settings page is with its first load; only `ready` has values that may be saved. */
export type LoadState = "loading" | "ready" | "failed";

/**
 * Saving replaces the stored settings, so it needs values that were really loaded: after a failed
 * load the form holds only empty defaults.
 */
export function canSave({
  load,
  dirty,
  saving,
}: {
  load: LoadState;
  dirty: boolean;
  saving: boolean;
}): boolean {
  return load === "ready" && dirty && !saving;
}

/**
 * The stored Cloud keys. `listed` is false when the API returned no list, which it does both when
 * none was ever saved and when the stored value cannot be decrypted.
 */
export function readCloudKeys(data: SettingsData): { entries: CloudKeyEntry[]; listed: boolean } {
  const value = data.firecrawl_api_keys;
  return Array.isArray(value) ? { entries: value, listed: true } : { entries: [], listed: false };
}
