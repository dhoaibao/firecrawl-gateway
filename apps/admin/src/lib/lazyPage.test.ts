import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement, Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { lazyPage } from "./lazyPage";

function Sample() {
  return createElement("p", null, "page");
}

function render(Page: ReturnType<typeof lazyPage>) {
  return renderToStaticMarkup(
    createElement(Suspense, { fallback: "loading" }, createElement(Page)),
  );
}

describe("lazyPage", () => {
  it("renders a preloaded page without the fallback and loads it once", async () => {
    let loads = 0;
    const Page = lazyPage(async () => {
      loads += 1;
      return { default: Sample };
    });

    await Page.preload();
    await Page.preload();

    assert.equal(render(Page), "<p>page</p>");
    assert.equal(loads, 1);
  });

  it("retries after a failed preload", async () => {
    let loads = 0;
    const Page = lazyPage(async () => {
      loads += 1;
      if (loads === 1) throw new Error("offline");
      return { default: Sample };
    });

    await assert.rejects(Page.preload(), /offline/);
    await Page.preload();

    assert.equal(render(Page), "<p>page</p>");
  });
});
