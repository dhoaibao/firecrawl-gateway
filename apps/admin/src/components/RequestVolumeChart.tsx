import { useState } from "react";

import { formatBucketTime, type RequestBucket } from "@/lib/requestBuckets";

interface RequestVolumeChartProps {
  buckets: RequestBucket[];
  /** Only the newest requests are loaded, so older traffic is missing from the chart. */
  capped: boolean;
}

export function RequestVolumeChart({ buckets, capped }: RequestVolumeChartProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  if (buckets.length === 0) {
    return (
      <div className="flex h-36 items-center justify-center rounded-lg border border-white/5 bg-surface-2 text-xs text-muted-foreground">
        No data
      </div>
    );
  }

  const maxBucketValue = Math.max(1, ...buckets.map((bucket) => bucket.success + bucket.error));
  const first = buckets[0];
  const last = buckets[buckets.length - 1];
  const time = (at: number) => formatBucketTime(at, first.start, last.end);
  // A filter change can leave the hover pointing past a shorter list.
  const hovered = hoveredIndex === null ? undefined : buckets[hoveredIndex];

  return (
    <div className="relative flex h-36 flex-col gap-1.5 overflow-hidden rounded-lg border border-white/5 bg-surface-2 px-4 py-3">
      <div className="absolute inset-x-4 top-1/2 border-t border-dashed border-white/10" />
      <div className="absolute inset-x-4 bottom-8 border-t border-dashed border-white/10" />

      {/* Tooltip */}
      {hovered && (
        <div className="pointer-events-none absolute top-2 right-2 z-10 rounded-md border border-white/10 bg-surface-4 px-2.5 py-1.5 shadow-lg animate-fade-in">
          <p className="text-[11px] text-muted-foreground">
            {time(hovered.start)} – {time(hovered.end)}
          </p>
          <div className="flex items-center gap-3 text-[11px]">
            <span className="inline-flex items-center gap-1.5 text-success-fg">
              <span className="size-1.5 rounded-full bg-success" />
              {hovered.success} success
            </span>
            <span className="inline-flex items-center gap-1.5 text-danger-fg">
              <span className="size-1.5 rounded-full bg-danger" />
              {hovered.error} error
            </span>
          </div>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 items-end gap-1">
        {buckets.map((bucket, i) => {
          const successHeight = Math.max(
            bucket.success ? 10 : 0,
            (bucket.success / maxBucketValue) * 100,
          );
          const errorHeight = Math.max(
            bucket.error ? 10 : 0,
            (bucket.error / maxBucketValue) * 100,
          );
          const delay = i * 20;

          return (
            <div
              // The spans move with every refresh; a time key would replay the animation.
              key={i}
              className="flex h-full flex-1 items-end justify-center rounded-md"
              onMouseEnter={() => setHoveredIndex(i)}
              onMouseLeave={() => setHoveredIndex(null)}
            >
              <div className="flex h-full w-full max-w-6 flex-col justify-end gap-0.5 transition-opacity duration-150 hover:opacity-80">
                {bucket.error > 0 ? (
                  <div
                    className="rounded-t-md bg-gradient-to-t from-danger/50 to-danger transition-all duration-300 animate-slide-up"
                    style={{ height: `${errorHeight}%`, animationDelay: `${delay}ms` }}
                  />
                ) : null}
                {bucket.success > 0 ? (
                  <div
                    className="rounded-t-md bg-gradient-to-t from-success/50 to-success transition-all duration-300 animate-slide-up"
                    style={{ height: `${successHeight}%`, animationDelay: `${delay}ms` }}
                  />
                ) : (
                  <div className="h-1 rounded-full bg-white/5" />
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex justify-between gap-2 text-[10px] text-muted-foreground">
        <span className="shrink-0">{time(first.start)}</span>
        {capped && <span className="truncate">Latest 500 requests</span>}
        <span className="shrink-0">{time(last.end)}</span>
      </div>
    </div>
  );
}
