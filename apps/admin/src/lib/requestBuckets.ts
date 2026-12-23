import type { AuditEntry, DateRange } from "@/types";

const bucketCount = 24;
// Keeps the spans non-empty when every request shares one instant.
const minRange = bucketCount * 1000;

export interface RequestBucket {
  start: number;
  end: number;
  success: number;
  error: number;
}

/**
 * Splits the time from the oldest request to `endAt` into equal spans. A request newer than
 * `endAt` (or `endAt` 0) moves the end to the newest request.
 */
export function buildRequestBuckets(entries: AuditEntry[], endAt: number): RequestBucket[] {
  const timed = entries
    .map((entry) => ({ at: Date.parse(entry.created_at), status: entry.status_code }))
    .filter(({ at }) => Number.isFinite(at));
  if (timed.length === 0) return [];

  const end = timed.reduce((latest, { at }) => Math.max(latest, at), endAt);
  const oldest = timed.reduce((first, { at }) => Math.min(first, at), end);
  const start = Math.min(oldest, end - minRange);
  const width = (end - start) / bucketCount;
  const buckets = Array.from({ length: bucketCount }, (_, index) => ({
    start: start + index * width,
    end: start + (index + 1) * width,
    success: 0,
    error: 0,
  }));

  for (const { at, status } of timed) {
    const bucket = buckets[Math.min(bucketCount - 1, Math.floor((at - start) / width))];
    if (status >= 200 && status < 400) bucket.success += 1;
    else bucket.error += 1;
  }
  return buckets;
}

/**
 * The chart ends at the last update, so recent quiet time shows. A custom date that leaves that
 * moment out returns 0: the chart then ends at its newest request.
 */
export function chartEnd(
  range: DateRange,
  custom: { day: string; month: string; year: string },
  updatedAt: number,
): number {
  if (range !== "custom") return updatedAt;
  const now = new Date(updatedAt);
  const covers = (filter: string, value: number) => filter === "all" || Number(filter) === value;
  const coversNow =
    covers(custom.day, now.getDate()) &&
    covers(custom.month, now.getMonth() + 1) &&
    covers(custom.year, now.getFullYear());
  return coversNow ? updatedAt : 0;
}

/** A time on a chart running from `first` to `last`, dated when those are different days and precise enough to tell its spans apart. */
export function formatBucketTime(at: number, first: number, last: number): string {
  const from = new Date(first);
  const to = new Date(last);
  return new Date(at).toLocaleString(undefined, {
    ...(from.getFullYear() !== to.getFullYear() ? { year: "numeric" } : {}),
    ...(from.toDateString() !== to.toDateString() ? { month: "short", day: "numeric" } : {}),
    hour: "2-digit",
    minute: "2-digit",
    ...((last - first) / bucketCount < 60_000 ? { second: "2-digit" } : {}),
  });
}
