import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { apiUrl, onUnauthorized } from "@/lib/api";
import { fetchCurrentAdmin, loginAdmin, logoutAdmin, resolveAuthGuard } from "@/lib/auth";

describe("admin auth session helpers", () => {
  it("restores the active admin identity on 200 and falls back to guest on 401 or error", async () => {
    const okFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      assert.equal(String(input), apiUrl("/admin/api/auth/me"));
      assert.equal(init?.credentials, "include");
      return new Response(JSON.stringify({ data: { email: "admin@example.com" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    assert.deepEqual(await fetchCurrentAdmin(okFetch), { email: "admin@example.com" });

    const unauthorizedFetch = (async () => new Response(null, { status: 401 })) as typeof fetch;
    assert.equal(await fetchCurrentAdmin(unauthorizedFetch), null);

    const networkErrorFetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    assert.equal(await fetchCurrentAdmin(networkErrorFetch), null);
  });

  it("handles login success and failure messages with cookie credentials", async () => {
    const okLogin = (async (input: string | URL | Request, init?: RequestInit) => {
      assert.equal(String(input), apiUrl("/admin/api/auth/login"));
      assert.equal(init?.method, "POST");
      assert.equal(init?.credentials, "include");
      assert.equal(init?.body, JSON.stringify({ email: "admin@example.com", password: "secret" }));
      return new Response(JSON.stringify({ data: { email: "admin@example.com" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    assert.deepEqual(await loginAdmin("admin@example.com", "secret", okLogin), {
      email: "admin@example.com",
    });

    const badLogin = (async () =>
      new Response(JSON.stringify({ error: "Invalid credentials" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    let signOuts = 0;
    const unsubscribe = onUnauthorized(() => (signOuts += 1));
    await assert.rejects(() => loginAdmin("admin@example.com", "wrong", badLogin), {
      message: "Invalid credentials",
    });
    assert.equal(signOuts, 0);
    unsubscribe();

    const nonJsonLogin = (async () => new Response("error", { status: 500 })) as typeof fetch;
    await assert.rejects(() => loginAdmin("admin@example.com", "wrong", nonJsonLogin), {
      message: "Login failed",
    });
  });

  it("posts logout with cookie credentials", async () => {
    let called = false;
    const logoutFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      called = true;
      assert.equal(String(input), apiUrl("/admin/api/auth/logout"));
      assert.equal(init?.method, "POST");
      assert.equal(init?.credentials, "include");
      return new Response(null, { status: 204 });
    }) as typeof fetch;

    await logoutAdmin(logoutFetch);
    assert.equal(called, true);
  });
});

describe("resolveAuthGuard", () => {
  it("handles loading, unauthenticated redirect, and authenticated render branches", () => {
    assert.equal(resolveAuthGuard({ loading: true, admin: null }), "loading");
    assert.equal(
      resolveAuthGuard({ loading: true, admin: { email: "admin@example.com" } }),
      "loading",
    );
    assert.equal(resolveAuthGuard({ loading: false, admin: null }), "redirect-login");
    assert.equal(
      resolveAuthGuard({ loading: false, admin: { email: "admin@example.com" } }),
      "allow",
    );
  });
});
