import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { api, ApiError, apiUrl } from "@/lib/api";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("apiUrl", () => {
  it("resolves same-origin paths by default and normalizes relative paths", () => {
    assert.equal(apiUrl("/admin/api/keys", ""), "/admin/api/keys");
    assert.equal(apiUrl("admin/api/keys", ""), "/admin/api/keys");
  });

  it("prepends configured VITE_API_BASE_URL without duplicate trailing slashes", () => {
    assert.equal(
      apiUrl("/admin/api/keys", "https://api.example.com///"),
      "https://api.example.com/admin/api/keys",
    );
    assert.equal(
      apiUrl("admin/api/keys", "https://api.example.com"),
      "https://api.example.com/admin/api/keys",
    );
  });

  it("leaves absolute http(s) URLs untouched regardless of base override", () => {
    assert.equal(
      apiUrl("https://other.example.com/v1/scrape", "https://api.example.com"),
      "https://other.example.com/v1/scrape",
    );
  });
});

describe("api client", () => {
  it("sends cookie credentials and JSON headers on requests", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ data: { ok: true } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const getRes = await api.get<{ data: { ok: boolean } }>("/admin/api/settings");
    assert.deepEqual(getRes, { data: { ok: true } });
    assert.equal(calls[0]?.init?.credentials, "include");
    assert.equal(calls[0]?.init?.method, "GET");

    await api.post("/admin/api/keys", { name: "ci" });
    assert.equal(calls[1]?.init?.credentials, "include");
    assert.equal(calls[1]?.init?.method, "POST");
    assert.equal(calls[1]?.init?.body, JSON.stringify({ name: "ci" }));
  });

  it("throws ApiError with JSON error message or fallback status text", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "Invalid key" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;

    await assert.rejects(
      () => api.get("/admin/api/keys"),
      (err: unknown) =>
        err instanceof ApiError && err.status === 400 && err.message === "Invalid key",
    );

    globalThis.fetch = (async () =>
      new Response("Bad Gateway", {
        status: 502,
        headers: { "content-type": "text/plain" },
      })) as typeof fetch;

    await assert.rejects(
      () => api.get("/admin/api/keys"),
      (err: unknown) =>
        err instanceof ApiError && err.status === 502 && err.message === "Request failed with 502",
    );
  });
});
