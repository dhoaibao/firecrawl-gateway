import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuditEntry } from "@/types";
import { buildRequestBuckets, chartEnd, formatBucketTime } from "./requestBuckets";

const hour = 3_600_000;
const now = Date.parse("2026-01-02T12:00:00Z");

function entry(at: number | string, status_code = 200): AuditEntry {
  const created_at = typeof at === "number" ? new Date(at).toISOString() : at;
  return { created_at, status_code } as AuditEntry;
}

const total = (buckets: ReturnType<typeof buildRequestBuckets>) =>
  buckets.reduce((sum, bucket) => sum + bucket.success + bucket.error, 0);

describe("buildRequestBuckets", () => {
  it("splits the time from the oldest request to the end into 24 equal spans", () => {
    const buckets = buildRequestBuckets([entry(now - 24 * hour)], now);
    assert.equal(buckets.length, 24);
    assert.equal(buckets[0].start, now - 24 * hour);
    assert.equal(buckets[23].end, now);
    for (const bucket of buckets) assert.equal(bucket.end - bucket.start, hour);
  });

  it("puts every request in the span holding its time", () => {
    const entries = [
      entry(now - 24 * hour),
      ...Array.from({ length: 150 }, (_, i) => entry(now - i * 1000)),
      entry(now - 12.5 * hour, 500),
    ];
    const buckets = buildRequestBuckets(entries, now);
    assert.equal(total(buckets), 152);
    assert.equal(buckets[0].success, 1);
    assert.equal(buckets[11].error, 1);
    assert.equal(buckets[23].success, 150);
  });

  it("counts 2xx and 3xx as success and the rest as errors", () => {
    const buckets = buildRequestBuckets(
      [entry(now, 204), entry(now, 302), entry(now, 404), entry(now, 0)],
      now,
    );
    assert.equal(buckets[23].success, 2);
    assert.equal(buckets[23].error, 2);
  });

  it("handles one request, equal times and no end time", () => {
    const buckets = buildRequestBuckets([entry(now), entry(now)], 0);
    assert.equal(buckets.length, 24);
    assert.equal(buckets[23].end, now);
    assert.equal(buckets[23].success, 2);
    assert.ok(buckets[0].end > buckets[0].start);
  });

  it("extends to a request newer than the end time", () => {
    const buckets = buildRequestBuckets([entry(now - hour), entry(now + hour)], now);
    assert.equal(buckets[23].end, now + hour);
    assert.equal(total(buckets), 2);
  });

  it("returns nothing when there is no request with a time", () => {
    assert.deepEqual(buildRequestBuckets([], now), []);
    assert.deepEqual(buildRequestBuckets([entry("not a date")], now), []);
  });
});

describe("formatBucketTime", () => {
  const local = (dayOfMonth: number, hours: number) =>
    new Date(2026, 0, dayOfMonth, hours).getTime();

  it("adds the date once the chart starts and ends on different days", () => {
    const sameDay = formatBucketTime(local(2, 9), local(2, 1), local(2, 23));
    const overMidnight = formatBucketTime(local(2, 9), local(1, 23), local(2, 22));
    assert.ok(overMidnight.length > sameDay.length);
  });

  it("adds seconds when a span is shorter than a minute", () => {
    const start = local(2, 9);
    const short = formatBucketTime(start, start, start + 10 * 60_000);
    const later = formatBucketTime(start + 25_000, start, start + 10 * 60_000);
    assert.notEqual(short, later);
  });

  it("adds the year when the chart spans two years", () => {
    const first = new Date(2025, 10, 18).getTime();
    assert.match(formatBucketTime(first, first, local(2, 9)), /2025/);
  });
});

describe("chartEnd", () => {
  const at = new Date(2026, 0, 2, 12).getTime();
  const all = { day: "all", month: "all", year: "all" };

  it("ends at the last update unless the custom date leaves it out", () => {
    assert.equal(chartEnd("all", all, at), at);
    assert.equal(chartEnd("today", all, at), at);
    assert.equal(chartEnd("custom", all, at), at);
    assert.equal(chartEnd("custom", { day: "02", month: "01", year: "2026" }, at), at);
    assert.equal(chartEnd("custom", { ...all, month: "01" }, at), at);
  });

  it("ends at the newest request when the custom date is another one", () => {
    assert.equal(chartEnd("custom", { ...all, day: "01" }, at), 0);
    assert.equal(chartEnd("custom", { ...all, month: "12" }, at), 0);
    assert.equal(chartEnd("custom", { ...all, year: "2025" }, at), 0);
  });
});
