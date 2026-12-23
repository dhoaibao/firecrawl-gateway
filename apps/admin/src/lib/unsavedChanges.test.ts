import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasUnsavedChanges, setUnsavedChanges, shouldBlockLeave } from "./unsavedChanges";

describe("shouldBlockLeave", () => {
  it("asks only when there are unsaved edits and the path changes", () => {
    assert.equal(shouldBlockLeave(true, "/cloud-keys", "/"), true);
    assert.equal(shouldBlockLeave(true, "/cloud-keys", "/cloud-keys"), false);
    assert.equal(shouldBlockLeave(false, "/cloud-keys", "/"), false);
    assert.equal(shouldBlockLeave(false, "/cloud-keys", "/cloud-keys"), false);
  });
});

describe("unsaved changes flag", () => {
  it("reports what the mounted page last set", () => {
    assert.equal(hasUnsavedChanges(), false);
    setUnsavedChanges(true);
    assert.equal(hasUnsavedChanges(), true);
    setUnsavedChanges(false);
    assert.equal(hasUnsavedChanges(), false);
  });
});
