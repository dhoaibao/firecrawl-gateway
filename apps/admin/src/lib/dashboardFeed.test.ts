import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "./api";
import {
  createOutageNotice,
  feedFailed,
  feedSucceeded,
  feedView,
  initialFeed,
  liveStatus,
  mustReport,
} from "./dashboardFeed";

const time = (at: number) => `t${at}`;

describe("dashboard feed", () => {
  it("is loading until the first answer, then failed or ready", () => {
    assert.equal(feedView(initialFeed), "loading");
    assert.equal(feedView(feedFailed(initialFeed)), "failed");
    assert.equal(feedView(feedSucceeded(initialFeed, 1)), "ready");
    assert.equal(feedView(feedSucceeded(feedFailed(initialFeed), 2)), "ready");
  });

  it("stays ready when a later refresh fails", () => {
    assert.equal(feedView(feedFailed(feedSucceeded(initialFeed, 1))), "ready");
  });

  it("describes a live, failing, recovered and paused feed", () => {
    const good = feedSucceeded(initialFeed, 1);
    assert.deepEqual(liveStatus(good, true, time), {
      tone: "live",
      text: "Monitoring live traffic",
    });
    const failing = feedFailed(feedFailed(good));
    assert.deepEqual(liveStatus(failing, true, time), {
      tone: "failing",
      text: "Updates failing · last updated t1",
    });
    assert.deepEqual(liveStatus(feedSucceeded(failing, 5), true, time), {
      tone: "live",
      text: "Monitoring live traffic",
    });
    assert.deepEqual(liveStatus(failing, false, time), {
      tone: "paused",
      text: "Live updates paused",
    });
  });

  it("does not claim live traffic before anything loaded", () => {
    assert.deepEqual(liveStatus(initialFeed, true, time), {
      tone: "paused",
      text: "Connecting…",
    });
    assert.deepEqual(liveStatus(feedFailed(initialFeed), true, time), {
      tone: "failing",
      text: "Updates failing",
    });
  });
});

describe("createOutageNotice", () => {
  it("notifies a background failure only once per outage", () => {
    const notice = createOutageNotice();
    assert.equal(notice.failed(false), true);
    assert.equal(notice.failed(false), false);
    notice.succeeded();
    assert.equal(notice.failed(false), true);
  });

  it("always reports an expired session, even during an outage", () => {
    const notice = createOutageNotice();
    notice.failed(false);
    assert.equal(notice.failed(mustReport(new ApiError("Session expired", 401), false)), true);
    assert.equal(notice.failed(mustReport(new ApiError("Down", 500), false)), false);
    assert.equal(mustReport(new Error("offline"), false), false);
    assert.equal(mustReport(new Error("offline"), true), true);
  });

  it("always notifies a failure the user asked for", () => {
    const notice = createOutageNotice();
    notice.failed(false);
    assert.equal(notice.failed(true), true);
    assert.equal(notice.failed(false), false);
  });
});
