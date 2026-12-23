import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canSave, readCloudKeys } from "./settingsForm";

describe("canSave", () => {
  const ready = { load: "ready", dirty: true, saving: false } as const;

  it("allows saving only loaded settings that changed, while no save is running", () => {
    assert.equal(canSave(ready), true);
    assert.equal(canSave({ ...ready, load: "loading" }), false);
    assert.equal(canSave({ ...ready, load: "failed" }), false);
    assert.equal(canSave({ ...ready, dirty: false }), false);
    assert.equal(canSave({ ...ready, saving: true }), false);
  });
});

describe("readCloudKeys", () => {
  it("marks a returned list as listed, even when it is empty", () => {
    const entries = [{ key: "fc-12345678", role: "cloud" as const }];
    assert.deepEqual(readCloudKeys({ firecrawl_api_keys: entries }), { entries, listed: true });
    assert.deepEqual(readCloudKeys({ firecrawl_api_keys: [] }), { entries: [], listed: true });
  });

  it("marks a missing or unreadable value as not listed", () => {
    assert.deepEqual(readCloudKeys({}), { entries: [], listed: false });
    assert.deepEqual(readCloudKeys({ firecrawl_api_keys: "not json" as never }), {
      entries: [],
      listed: false,
    });
  });
});
