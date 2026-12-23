import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { paginate } from "./pagination";

describe("paginate", () => {
  it("returns the bounds of the requested page", () => {
    assert.deepEqual(paginate(15, 1, 10), { page: 1, pageCount: 2, start: 0, end: 10 });
    assert.deepEqual(paginate(15, 2, 10), { page: 2, pageCount: 2, start: 10, end: 15 });
  });

  it("never returns a page past the last one or before the first", () => {
    assert.deepEqual(paginate(15, 2, 25), { page: 1, pageCount: 1, start: 0, end: 15 });
    assert.deepEqual(paginate(10, 2, 10), { page: 1, pageCount: 1, start: 0, end: 10 });
    assert.deepEqual(paginate(15, 0, 10), { page: 1, pageCount: 2, start: 0, end: 10 });
  });

  it("gives an empty first page when there are no items", () => {
    assert.deepEqual(paginate(0, 3, 10), { page: 1, pageCount: 1, start: 0, end: 0 });
  });
});
