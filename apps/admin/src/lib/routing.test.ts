import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { backendLabel, ROUTE_MODES, routeModeLabel } from "./routing";

describe("routing labels", () => {
  const values = ["self-hosted-first", "self-hosted-only", "cloud-first", "cloud-only", "hybrid"];

  it("keeps the values the API understands", () => {
    assert.deepEqual(
      ROUTE_MODES.map((mode): string => mode.value),
      values,
    );
  });

  it("shows the self-hosted backend as Local", () => {
    assert.deepEqual(
      ROUTE_MODES.map((mode): string => mode.label),
      [
        "Local first (fallback to Cloud)",
        "Local only",
        "Cloud first (fallback to Local)",
        "Cloud only",
        "Hybrid (Cloud keys, then Local, then fallback keys)",
      ],
    );
    assert.deepEqual(values.map(routeModeLabel), [
      "Local first",
      "Local only",
      "Cloud first",
      "Cloud only",
      "Hybrid",
    ]);
    assert.deepEqual(["self-hosted", "cloud"].map(backendLabel), ["Local", "Cloud"]);
  });

  it("returns a value it does not know unchanged", () => {
    assert.deepEqual(["cache", "none", "toString"].map(backendLabel), [
      "cache",
      "none",
      "toString",
    ]);
    assert.deepEqual(["", "other", "constructor"].map(routeModeLabel), [
      "",
      "other",
      "constructor",
    ]);
  });
});
