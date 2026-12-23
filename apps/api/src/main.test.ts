import { gzipSync } from "node:zlib";
import { SocketAddress } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Capture the options the REAL createApp() passes to fastify-raw-body while
// passing through to the genuine implementation, so this test guards the
// actual registration (main.ts) instead of a hand-built Fastify instance.
const capturedRawBodyOptions: Array<Record<string, unknown> | undefined> = [];

vi.mock("fastify-raw-body", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fastify-raw-body")>();
  const realPlugin = actual.default as unknown as ((...pluginArgs: unknown[]) => unknown) &
    Record<PropertyKey, unknown>;
  const plugin = (...args: unknown[]) => {
    capturedRawBodyOptions.push(args[1] as Record<string, unknown> | undefined);
    return realPlugin(...args);
  };
  // fastify-plugin attaches skip-override/plugin-meta symbols to the exported
  // function; copying them keeps Fastify from creating a child encapsulation
  // context, so decorations and hooks land on the root instance as in prod.
  return { default: Object.assign(plugin, realPlugin) };
});

// Must run before "./main" is imported (static imports are hoisted), so the
// test environment is complete before the module evaluates. main.ts only
// starts listening when run directly, so importing it here does not bind a port.
const savedEnv = vi.hoisted(() => {
  const saved = { ...process.env };
  Object.assign(process.env, {
    DATABASE_URL: "postgresql://user:password@localhost:5432/firecrawl_gateway_test",
    // Prisma connects lazily on first query, so a non-listening URL is safe here.
    FIRECRAWL_KEYS_ENCRYPTION_KEY:
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    AUTH_ENABLED: "false",
    ADMIN_ORIGIN: "https://admin.example.com",
    LOG_LEVEL: "silent",
    METRICS_TOKEN: "test-metrics-token-0123456789",
  });
  return saved;
});

import { createApp, drainAndClose } from "./main";
import { PrismaService } from "./prisma/prisma.service";
import { ApiKeysService } from "./api-keys/api-keys.service";
import { AuditService } from "./audit/audit.service";
import { SettingsService } from "./settings/settings.service";
import { MetricsService } from "./metrics/metrics.service";
import { RateLimitMiddleware } from "./common/rate-limit.middleware";

let app: Awaited<ReturnType<typeof createApp>>;

beforeAll(async () => {
  app = await createApp();
});

afterAll(async () => {
  await app?.close();
  process.env = savedEnv;
});

describe("raw request body handling", () => {
  it("registers fastify-raw-body via createApp with UTF-8 decoding", () => {
    expect(capturedRawBodyOptions).toEqual([
      { field: "rawBody", global: true, encoding: "utf8", runFirst: true },
    ]);
  });

  it("keeps the malformed JSON 400 through the real app pipeline", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/test",
      headers: { "content-type": "application/json" },
      payload: '{"x":',
    });

    expect(response.statusCode).toBe(400);
    // The real createApp pipeline serializes the parse failure through the
    // Nest/Fastify exception handling, which differs from a bare Fastify
    // instance: statusCode + message only, no code/error fields.
    expect(JSON.parse(response.body)).toEqual({
      statusCode: 400,
      message: "Body is not valid JSON but content-type is set to 'application/json'",
    });
  });
});

describe("metrics endpoint", () => {
  it("rejects a scrape without the bearer token through the real pipeline", async () => {
    const response = await app.inject({ method: "GET", url: "/admin/api/metrics" });

    expect(response.statusCode).toBe(401);
    expect(response.body).not.toContain("gateway_request_duration_seconds");
  });

  it("serves Prometheus text for the configured token", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/admin/api/metrics",
      headers: { authorization: "Bearer test-metrics-token-0123456789" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toMatch(/^text\/plain/);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain("# TYPE gateway_request_duration_seconds histogram");
    expect(response.body).toContain("# TYPE gateway_rate_limited_total counter");
  });

  it("scrapes without querying Postgres even when the database is unreachable", async () => {
    // The limiter flushes to Postgres through $queryRaw; the metrics route must bypass it.
    // A client IP no other test uses, so a counted request would flush on first sight.
    const queryRaw = vi.spyOn(app.get(PrismaService), "$queryRaw");

    const response = await app.inject({
      method: "GET",
      url: "/admin/api/metrics",
      remoteAddress: "198.51.100.30",
      headers: { authorization: "Bearer test-metrics-token-0123456789" },
    });

    expect(response.statusCode).toBe(200);
    expect(queryRaw).not.toHaveBeenCalled();
    queryRaw.mockRestore();
  });
});

describe("per-IP rate limiting through the real pipeline", () => {
  // Each test uses its own client IP: the limiter always syncs with Postgres the
  // first time it sees an IP, so the stubbed count below applies deterministically.
  function stubStoredCount(count: number) {
    return vi
      .spyOn(app.get(PrismaService), "$queryRaw")
      .mockResolvedValue([{ count, reset_at: new Date(Date.now() + 60_000) }] as never);
  }

  it("answers 429 with the contract body and headers once an IP is over the limit", async () => {
    const queryRaw = stubStoredCount(1_000);
    const recordRateLimited = vi.spyOn(app.get(MetricsService), "recordRateLimited");

    const response = await app.inject({
      method: "GET",
      url: "/not-a-route",
      remoteAddress: "198.51.100.10",
    });

    expect(response.statusCode).toBe(429);
    expect(JSON.parse(response.body)).toEqual({
      success: false,
      error: "Too many requests. Please try again later.",
    });
    expect(response.headers["x-ratelimit-limit"]).toBe("300");
    expect(response.headers["x-ratelimit-remaining"]).toBe("0");
    expect(response.headers["x-ratelimit-reset"]).toBeDefined();
    expect(response.headers["x-request-id"]).toBeDefined();
    expect(recordRateLimited).toHaveBeenCalledTimes(1);
    queryRaw.mockRestore();
    recordRateLimited.mockRestore();
  });

  it("lets an under-limit IP through with the rate-limit headers", async () => {
    const queryRaw = stubStoredCount(5);

    const response = await app.inject({
      method: "GET",
      url: "/not-a-route",
      remoteAddress: "198.51.100.11",
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers["x-ratelimit-limit"]).toBe("300");
    expect(response.headers["x-ratelimit-remaining"]).toBe("295");
    queryRaw.mockRestore();
  });

  it("limits the admin login route, which has no other throttle", async () => {
    const queryRaw = stubStoredCount(1_000);

    const response = await app.inject({
      method: "POST",
      url: "/admin/api/auth/login",
      remoteAddress: "198.51.100.12",
      payload: { email: "a@example.com", password: "wrong" },
    });

    expect(response.statusCode).toBe(429);
    queryRaw.mockRestore();
  });

  it.each(["/health", "/ready", "/admin/api/metrics"])(
    "does not count or header %s even for an IP over the limit",
    async (url) => {
      const queryRaw = stubStoredCount(1_000);

      const response = await app.inject({
        method: "GET",
        url,
        remoteAddress: "198.51.100.20",
        headers: { authorization: "Bearer test-metrics-token-0123456789" },
      });

      expect(response.statusCode).not.toBe(429);
      expect(response.headers["x-ratelimit-limit"]).toBeUndefined();
      // /ready issues its own readiness query; the limiter itself must add none.
      if (url !== "/ready") expect(queryRaw).not.toHaveBeenCalled();
      queryRaw.mockRestore();
    },
  );
});

describe("graceful shutdown ordering", () => {
  it("persists pending per-key counts, per-IP counts, and audit entries before the database disconnects", async () => {
    const closing = await createApp();
    const order: string[] = [];
    const drainAudit = AuditService.prototype.onModuleDestroy;
    vi.spyOn(AuditService.prototype, "onModuleDestroy").mockImplementation(async function (
      this: AuditService,
    ) {
      order.push("audit-drain");
      await drainAudit.call(this);
    });
    const drain = ApiKeysService.prototype.onModuleDestroy;
    vi.spyOn(ApiKeysService.prototype, "onModuleDestroy").mockImplementation(async function (
      this: ApiKeysService,
    ) {
      order.push("api-keys-drain");
      await drain.call(this);
    });
    const drainIp = RateLimitMiddleware.prototype.onModuleDestroy;
    vi.spyOn(RateLimitMiddleware.prototype, "onModuleDestroy").mockImplementation(async function (
      this: RateLimitMiddleware,
    ) {
      order.push("ip-limit-drain");
      await drainIp.call(this);
    });
    const disconnect = PrismaService.prototype.onApplicationShutdown;
    vi.spyOn(PrismaService.prototype, "onApplicationShutdown").mockImplementation(async function (
      this: PrismaService,
    ) {
      order.push("prisma-disconnect");
      await disconnect.call(this);
    });

    try {
      await closing.close();
    } finally {
      vi.restoreAllMocks();
    }

    expect(order.at(-1)).toBe("prisma-disconnect");
    expect(order).toEqual(
      expect.arrayContaining(["api-keys-drain", "audit-drain", "ip-limit-drain"]),
    );
    expect(order).toHaveLength(4);
  });

  it("flushes a pending current-window IP delta to Postgres before Prisma disconnects", async () => {
    const closing = await createApp();
    const prisma = closing.get(PrismaService);
    const events: string[] = [];
    const queryRaw = vi.spyOn(prisma, "$queryRaw").mockImplementation((() => {
      events.push("flush");
      return Promise.resolve([{ count: 1, reset_at: new Date(Date.now() + 60_000) }]);
    }) as never);
    const disconnect = vi.spyOn(prisma, "$disconnect").mockImplementation(async () => {
      events.push("disconnect");
    });

    try {
      // First hit syncs immediately; second hit within the flush interval leaves pendingDelta = 1.
      await closing.inject({ method: "GET", url: "/not-a-route", remoteAddress: "198.51.100.77" });
      await closing.inject({ method: "GET", url: "/not-a-route", remoteAddress: "198.51.100.77" });
      expect(queryRaw).toHaveBeenCalledTimes(1);

      await closing.close();

      expect(queryRaw).toHaveBeenCalledTimes(2);
      expect(events).toEqual(["flush", "flush", "disconnect"]);
    } finally {
      queryRaw.mockRestore();
      disconnect.mockRestore();
    }
  });
});

describe("graceful shutdown", () => {
  it("drains the HTTP server before destroying modules and tolerates the second close", async () => {
    const stopping = await createApp();
    const order: string[] = [];
    const adapter = stopping.getHttpAdapter();
    const closeHttp = adapter.close.bind(adapter);
    vi.spyOn(adapter, "close").mockImplementation(async () => {
      order.push("http");
      await closeHttp();
    });
    const drainIp = RateLimitMiddleware.prototype.onModuleDestroy;
    vi.spyOn(RateLimitMiddleware.prototype, "onModuleDestroy").mockImplementation(async function (
      this: RateLimitMiddleware,
    ) {
      order.push("ip-drain");
      await drainIp.call(this);
    });
    // PrismaService disconnects in onApplicationShutdown after module drains complete.
    const destroyPrisma = PrismaService.prototype.onApplicationShutdown;
    vi.spyOn(PrismaService.prototype, "onApplicationShutdown").mockImplementation(async function (
      this: PrismaService,
    ) {
      order.push("prisma");
      await destroyPrisma.call(this);
    });

    try {
      await expect(drainAndClose(stopping)).resolves.toBeUndefined();
    } finally {
      vi.restoreAllMocks();
    }

    expect(order).toEqual(["http", "ip-drain", "http", "prisma"]);
  });
});

describe("proxy response headers through real Fastify", () => {
  it.each([
    [200, "streamed"],
    [404, "buffered"],
  ] as const)(
    "preserves gateway CORS, Helmet, request-id, rate-limit, and merged Vary on a %s %s response",
    async (status, _kind) => {
      const queryRaw = vi
        .spyOn(app.get(PrismaService), "$queryRaw")
        .mockResolvedValue([{ count: 1, reset_at: new Date(Date.now() + 60_000) }] as never);
      const getSettings = vi.spyOn(app.get(SettingsService), "getSettings").mockResolvedValue({
        default_route_mode: {
          key: "default_route_mode",
          value: "self-hosted-only",
          updated_at: new Date().toISOString(),
        },
        firecrawl_api_keys: null,
        response_cache_ttl_seconds: null,
      });
      const appendAudit = vi
        .spyOn(app.get(AuditService), "appendAudit")
        .mockResolvedValue(undefined);
      const payload = JSON.stringify({ success: status === 200, status });
      const fetchMock = vi.fn().mockResolvedValue(
        // On Bun the gateway decompresses upstream bodies itself; Node's `fetch` already has.
        new Response(process.versions.bun ? gzipSync(payload) : payload, {
          status,
          headers: {
            "content-type": "application/json",
            "content-encoding": "gzip",
            "access-control-allow-origin": "https://evil.example",
            "x-content-type-options": "bad",
            "x-request-id": "upstream-req-id",
            "x-ratelimit-limit": "9999",
            vary: "Accept-Encoding",
          },
        }),
      );
      vi.stubGlobal("fetch", fetchMock);

      try {
        const response = await app.inject({
          method: "POST",
          url: "/v1/scrape",
          remoteAddress: "198.51.100.40",
          headers: {
            origin: "https://admin.example.com",
            "x-request-id": "gw-req-42",
            "content-type": "application/json",
          },
          payload: JSON.stringify({ url: "https://example.com" }),
        });

        expect(response.statusCode).toBe(status);
        expect(response.body).toBe(payload);
        expect(response.headers["access-control-allow-origin"]).toBe("https://admin.example.com");
        expect(response.headers["access-control-allow-credentials"]).toBe("true");
        expect(response.headers["x-content-type-options"]).toBe("nosniff");
        expect(response.headers["x-request-id"]).toBe("gw-req-42");
        expect(response.headers["x-ratelimit-limit"]).toBe("300");
        expect(response.headers["content-encoding"]).toBeUndefined();
        const varyTokens = String(response.headers.vary || "")
          .split(",")
          .map((t) => t.trim().toLowerCase());
        expect(varyTokens).toContain("accept-encoding");
        expect(varyTokens).toContain("origin");
      } finally {
        vi.unstubAllGlobals();
        queryRaw.mockRestore();
        getSettings.mockRestore();
        appendAudit.mockRestore();
      }
    },
  );

  it("bounds oversized chunked upstream error responses and rebuilds valid JSON framing", async () => {
    const queryRaw = vi
      .spyOn(app.get(PrismaService), "$queryRaw")
      .mockResolvedValue([{ count: 1, reset_at: new Date(Date.now() + 60_000) }] as never);
    const getSettings = vi.spyOn(app.get(SettingsService), "getSettings").mockResolvedValue({
      default_route_mode: {
        key: "default_route_mode",
        value: "self-hosted-only",
        updated_at: new Date().toISOString(),
      },
      firecrawl_api_keys: null,
      response_cache_ttl_seconds: null,
    });
    const appendAudit = vi.spyOn(app.get(AuditService), "appendAudit").mockResolvedValue(undefined);
    const oversized = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(70 * 1024).fill(65));
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(oversized, {
          status: 422,
          headers: { "content-type": "text/plain", etag: '"oversized"' },
        }),
      ),
    );

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/scrape",
        remoteAddress: "198.51.100.41",
        headers: {
          origin: "https://admin.example.com",
          "x-request-id": "gw-req-oversized",
          "content-type": "application/json",
        },
        payload: JSON.stringify({ url: "https://example.com" }),
      });

      expect(response.statusCode).toBe(422);
      expect(response.headers["content-type"]).toBe("application/json; charset=utf-8");
      expect(response.headers.etag).toBeUndefined();
      expect(response.headers["access-control-allow-origin"]).toBe("https://admin.example.com");
      expect(response.headers["x-request-id"]).toBe("gw-req-oversized");
      expect(response.headers["content-length"]).toBe(String(Buffer.byteLength(response.body)));
      expect(JSON.parse(response.body)).toMatchObject({ success: false, truncated: true });
    } finally {
      vi.unstubAllGlobals();
      queryRaw.mockRestore();
      getSettings.mockRestore();
      appendAudit.mockRestore();
    }
  });
});

describe("TRUST_PROXY IP/CIDR attribution through real Fastify", () => {
  async function runWithTrustProxy(
    trustProxy: string,
    requests: Array<{ remoteAddress: string; forwardedFor: string }>,
  ): Promise<string[]> {
    const previous = process.env.TRUST_PROXY;
    process.env.TRUST_PROXY = trustProxy;
    let trustedApp: Awaited<ReturnType<typeof createApp>> | undefined;
    try {
      trustedApp = await createApp();
      const seenKeys: string[] = [];
      const queryRaw = vi
        .spyOn(trustedApp.get(PrismaService), "$queryRaw")
        .mockImplementation(((sql: { values?: unknown[] }) => {
          seenKeys.push(String(sql.values?.[0] ?? ""));
          return Promise.resolve([{ count: 1, reset_at: new Date(Date.now() + 60_000) }]);
        }) as never);
      try {
        for (const req of requests) {
          await trustedApp.inject({
            method: "GET",
            url: "/not-a-route",
            remoteAddress: req.remoteAddress,
            headers: { "x-forwarded-for": req.forwardedFor },
          });
        }
        return seenKeys;
      } finally {
        queryRaw.mockRestore();
      }
    } finally {
      await trustedApp?.close();
      if (previous === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = previous;
    }
  }

  it("trusts X-Forwarded-For only from configured IPv4 and IPv6 hosts and CIDRs", async () => {
    const seenKeys = await runWithTrustProxy("198.51.100.1, 203.0.113.0/24, ::1, fd00::/64", [
      { remoteAddress: "198.51.100.1", forwardedFor: "192.0.2.55" },
      { remoteAddress: "203.0.113.42", forwardedFor: "192.0.2.77" },
      { remoteAddress: "::1", forwardedFor: "2001:db8::10" },
      { remoteAddress: "fd00::25", forwardedFor: "2001:db8::20" },
      { remoteAddress: "198.51.100.99", forwardedFor: "192.0.2.88" },
      { remoteAddress: "2001:db8::99", forwardedFor: "192.0.2.89" },
    ]);

    expect(seenKeys).toEqual([
      "192.0.2.55",
      "192.0.2.77",
      "2001:db8::10",
      "2001:db8::20",
      "198.51.100.99",
      "2001:db8::99",
    ]);
  });

  it("starts Fastify and attributes IPv4 and IPv6 /0 CIDRs without throwing", async () => {
    const ipv4Keys = await runWithTrustProxy("0.0.0.0/0", [
      { remoteAddress: "198.51.100.1", forwardedFor: "192.0.2.10" },
      { remoteAddress: "2001:db8::99", forwardedFor: "192.0.2.11" },
    ]);
    expect(ipv4Keys).toEqual(["192.0.2.10", "2001:db8::99"]);

    const ipv6Keys = await runWithTrustProxy("::/0", [
      { remoteAddress: "2001:db8::99", forwardedFor: "2001:db8::12" },
      { remoteAddress: "::ffff:198.51.100.1", forwardedFor: "192.0.2.10" },
      { remoteAddress: "198.51.100.1", forwardedFor: "192.0.2.13" },
    ]);
    expect(ipv6Keys).toEqual(["2001:db8::12", "192.0.2.10", "192.0.2.13"]);
  });

  it.each(["fe80::1%eth0", "fe80::1%en0.1"])(
    "rejects zone-scoped IPv6 literal %j at startup",
    async (value) => {
      await expect(runWithTrustProxy(value, [])).rejects.toThrow(/TRUST_PROXY/);
    },
  );

  it("matches SocketAddress-formatted dotted and hex IPv6 peers and forwarded chains while preserving genuine IPv4-mapped trust", async () => {
    const socketPeer = "::192.0.2.1";
    // Node reports this peer in dotted form; Bun keeps the hex form, which is covered below.
    if (!process.versions.bun)
      expect(new SocketAddress({ address: "::c000:201", family: "ipv6" }).address).toBe(socketPeer);

    const requests = [
      { remoteAddress: socketPeer, forwardedFor: "2001:db8::50" },
      { remoteAddress: "::c000:201", forwardedFor: "2001:db8::51" },
      { remoteAddress: "192.0.2.1", forwardedFor: "192.0.2.99" },
      { remoteAddress: "::ffff:192.0.2.1", forwardedFor: "192.0.2.98" },
    ];
    for (const tp of [
      "::192.0.2.1",
      "::c000:201",
      "::192.0.2.1/128",
      "::192.0.2.0/120",
      "::c000:200/120",
    ]) {
      const seen = await runWithTrustProxy(tp, requests);
      expect(seen).toEqual(["2001:db8::50", "2001:db8::51", "192.0.2.1", "::ffff:192.0.2.1"]);
    }

    // Unrelated IPv4 allowlist must reject ::192.0.2.1 / ::c000:201 while trusting 192.0.2.1 and ::ffff:192.0.2.1.
    const ipv4Only = await runWithTrustProxy("192.0.2.1", requests);
    expect(ipv4Only).toEqual([socketPeer, "::c000:201", "192.0.2.99", "192.0.2.98"]);

    // Mixed list + multi-hop X-Forwarded-For chains containing SocketAddress-formatted hops.
    const mixed = await runWithTrustProxy("198.51.100.1, ::192.0.2.0/120", [
      { remoteAddress: "198.51.100.1", forwardedFor: `192.0.2.55, ${socketPeer}` },
      { remoteAddress: "198.51.100.1", forwardedFor: "2001:db8::51, ::c000:201" },
      { remoteAddress: socketPeer, forwardedFor: "2001:db8::52" },
      { remoteAddress: "192.0.2.1", forwardedFor: "192.0.2.99" },
    ]);
    expect(mixed).toEqual(["192.0.2.55", "2001:db8::51", "2001:db8::52", "192.0.2.1"]);

    // Genuine IPv4-mapped ::ffff:* retains IPv4-mapped matching without trusting ::192.0.2.1.
    for (const mappedTp of ["::ffff:192.0.2.1", "::ffff:192.0.2.0/120"]) {
      const seen = await runWithTrustProxy(mappedTp, requests);
      expect(seen).toEqual([socketPeer, "::c000:201", "192.0.2.99", "192.0.2.98"]);
    }
  });
});
