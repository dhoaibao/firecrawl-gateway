import { describe, expect, it } from "vitest";
import { compileTrustProxy, loadConfig } from "./config";

const baseEnv: NodeJS.ProcessEnv = {
  DATABASE_URL: "postgresql://localhost/firecrawl",
  FIRECRAWL_KEYS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  ADMIN_EMAIL: "admin@example.com",
  ADMIN_PASSWORD: "correct-password",
  SESSION_SECRET: "session-secret",
};

describe("loadConfig", () => {
  it.each([undefined, "", "   "])(
    "requires SESSION_SECRET when authentication is enabled (%j)",
    (sessionSecret) => {
      expect(() => loadConfig({ ...baseEnv, SESSION_SECRET: sessionSecret })).toThrow(
        /SESSION_SECRET is required/,
      );
    },
  );

  it("loads an authenticated configuration with a session secret", () => {
    expect(loadConfig(baseEnv).sessionSecret).toBe("session-secret");
  });

  it("reads SESSION_SECURE and leaves it undefined when unset or unrecognized", () => {
    expect(loadConfig(baseEnv).sessionSecure).toBeUndefined();
    expect(loadConfig({ ...baseEnv, SESSION_SECURE: "maybe" }).sessionSecure).toBeUndefined();
    expect(loadConfig({ ...baseEnv, SESSION_SECURE: "true" }).sessionSecure).toBe(true);
    expect(loadConfig({ ...baseEnv, SESSION_SECURE: "OFF" }).sessionSecure).toBe(false);
  });

  it.each([
    [undefined, false],
    ["", false],
    ["false", false],
    ["0", false],
    ["No", false],
    ["off", false],
    ["true", true],
    ["TRUE", true],
    ["1", true],
    ["yes", true],
    ["ON", true],
  ])("parses TRUST_PROXY=%j as %s", (value, expected) => {
    expect(loadConfig({ ...baseEnv, TRUST_PROXY: value }).trustProxy).toBe(expected);
  });

  it.each([
    ["10.0.0.1", ["10.0.0.1"]],
    ["127.0.0.1, 172.30.250.10/32", ["127.0.0.1", "172.30.250.10/32"]],
    ["::1, fd00::/64", ["::1", "fd00::/64"]],
    ["0.0.0.0/0", ["0.0.0.0/0"]],
    ["::/0", ["::/0"]],
    ["::192.0.2.1", ["::192.0.2.1"]],
    ["::192.0.2.0/120", ["::192.0.2.0/120"]],
    ["::ffff:192.0.2.1", ["::ffff:192.0.2.1"]],
  ])("parses IP/CIDR TRUST_PROXY=%j as %j", (value, expected) => {
    expect(loadConfig({ ...baseEnv, TRUST_PROXY: value }).trustProxy).toEqual(expected);
  });

  it("compiles TRUST_PROXY lists into a BlockList predicate matching equivalent IPv6 spellings and rejecting zones", () => {
    expect(compileTrustProxy(false)).toBe(false);
    expect(compileTrustProxy(true)).toBe(true);
    const matcher = compileTrustProxy(["198.51.100.1", "::192.0.2.0/120"]) as (
      addr: string,
    ) => boolean;
    expect(matcher("198.51.100.1")).toBe(true);
    expect(matcher("::ffff:198.51.100.1")).toBe(true);
    expect(matcher("::192.0.2.1")).toBe(true);
    expect(matcher("::c000:201")).toBe(true);
    expect(matcher("192.0.2.1")).toBe(false);
    expect(matcher("::ffff:192.0.2.1")).toBe(false);
    expect(matcher("fe80::1%eth0")).toBe(false);
    expect(matcher("")).toBe(false);
    expect(matcher("not-an-ip")).toBe(false);
  });

  it.each([
    "2",
    "maybe",
    "loopback",
    "10.0.0.1,",
    ",10.0.0.1",
    "10.0.0.1, ,10.0.0.2",
    "10.0.0.1/33",
    "::1/129",
    "10.0.0.1/08",
    "10.0.0.1/-1",
    "999.0.0.1",
    "10.0.0.1/1/2",
    "fe80::1%eth0",
    "fe80::1%en0.1",
    "fe80::1%eth0/64",
  ])("fails startup for the malformed or unsupported TRUST_PROXY=%j", (value) => {
    expect(() => loadConfig({ ...baseEnv, TRUST_PROXY: value })).toThrow(/TRUST_PROXY/);
  });

  it("exposes NODE_ENV through config, empty when unset", () => {
    expect(loadConfig({ ...baseEnv, NODE_ENV: "production" }).nodeEnv).toBe("production");
    expect(loadConfig(baseEnv).nodeEnv).toBe("");
  });

  it("accepts an optional Redis TCP URL", () => {
    expect(loadConfig({ ...baseEnv, REDIS_URL: "redis://localhost:6379" }).redisUrl).toBe(
      "redis://localhost:6379",
    );
    expect(loadConfig(baseEnv).redisUrl).toBe("");
  });

  it("leaves the metrics endpoint disabled unless a sufficiently long METRICS_TOKEN is set", () => {
    expect(loadConfig(baseEnv).metricsToken).toBe("");
    expect(loadConfig({ ...baseEnv, METRICS_TOKEN: "0123456789abcdef" }).metricsToken).toBe(
      "0123456789abcdef",
    );
    expect(() => loadConfig({ ...baseEnv, METRICS_TOKEN: "short" })).toThrow(/METRICS_TOKEN/);
  });

  it("bounds the response cache memory and no longer reads moved settings from env", () => {
    expect(loadConfig(baseEnv).responseCacheMaxBytes).toBe(67_108_864);
    expect(
      loadConfig({ ...baseEnv, RESPONSE_CACHE_MAX_BYTES: "10485760" }).responseCacheMaxBytes,
    ).toBe(10_485_760);
    expect(() => loadConfig({ ...baseEnv, RESPONSE_CACHE_MAX_BYTES: "1000" })).toThrow();

    // The TTL and the alert settings live on the Configure page now, so env values are ignored.
    const config = loadConfig({
      ...baseEnv,
      RESPONSE_CACHE_TTL_SECONDS: "900",
      TELEGRAM_BOT_TOKEN: "not even validated",
      ALERT_CREDITS_LOW_THRESHOLD: "250",
    }) as Record<string, unknown>;
    expect(config).not.toHaveProperty("responseCacheTtlSeconds");
    expect(config).not.toHaveProperty("telegramBotToken");
    expect(config).not.toHaveProperty("alertCreditsLowThreshold");
  });

  it("configures the self-hosted circuit breaker with safe defaults and a disable switch", () => {
    const defaults = loadConfig(baseEnv);
    expect(defaults.selfHostedBreakerFailureThreshold).toBe(5);
    expect(defaults.selfHostedBreakerCooldownMs).toBe(30_000);

    const custom = loadConfig({
      ...baseEnv,
      SELF_HOSTED_BREAKER_FAILURE_THRESHOLD: "0",
      SELF_HOSTED_BREAKER_COOLDOWN_MS: "5000",
    });
    expect(custom.selfHostedBreakerFailureThreshold).toBe(0);
    expect(custom.selfHostedBreakerCooldownMs).toBe(5000);

    expect(() => loadConfig({ ...baseEnv, SELF_HOSTED_BREAKER_FAILURE_THRESHOLD: "-1" })).toThrow();
    expect(() => loadConfig({ ...baseEnv, SELF_HOSTED_BREAKER_COOLDOWN_MS: "0" })).toThrow();
  });

  it("defaults the self-hosted Firecrawl to the Compose stack and trims trailing slashes", () => {
    expect(loadConfig(baseEnv).selfHostedBaseUrl).toBe("http://127.0.0.1:3002");
    expect(
      loadConfig({ ...baseEnv, FIRECRAWL_SELF_HOSTED_URL: "http://firecrawl:3002/" })
        .selfHostedBaseUrl,
    ).toBe("http://firecrawl:3002");
  });

  it.each([
    [undefined, true],
    ["", true],
    ["   ", true],
    ["true", true],
    ["1", true],
    ["yes", true],
    ["ON", true],
    ["false", false],
    ["0", false],
    ["No", false],
    ["off", false],
  ])("parses AUTH_ENABLED=%j as %s", (value, expected) => {
    const env = expected ? baseEnv : { ...baseEnv, SESSION_SECRET: undefined };
    expect(loadConfig({ ...env, AUTH_ENABLED: value }).authEnabled).toBe(expected);
  });

  it.each(["", "   "])(
    "keeps authentication on and requires admin credentials for a blank AUTH_ENABLED=%j",
    (value) => {
      expect(() =>
        loadConfig({
          DATABASE_URL: baseEnv.DATABASE_URL,
          FIRECRAWL_KEYS_ENCRYPTION_KEY: baseEnv.FIRECRAWL_KEYS_ENCRYPTION_KEY,
          AUTH_ENABLED: value,
        }),
      ).toThrow(/ADMIN_EMAIL is required/);
    },
  );

  it.each(["maybe", "2", "enabled"])(
    "fails startup for the unrecognized AUTH_ENABLED=%j",
    (value) => {
      expect(() => loadConfig({ ...baseEnv, AUTH_ENABLED: value })).toThrow();
    },
  );

  it("allows an empty session secret when authentication is disabled", () => {
    const config = loadConfig({ AUTH_ENABLED: "false", ...baseEnv, SESSION_SECRET: undefined });

    expect(config.authEnabled).toBe(false);
    expect(config.sessionSecret).toBe("");
  });

  it("preserves defaults, numeric coercion, and URL/origin slash trimming under Zod 4", () => {
    const defaults = loadConfig(baseEnv);
    expect(defaults).toMatchObject({
      port: 8080,
      cloudBaseUrl: "https://api.firecrawl.dev",
      selfHostedBaseUrl: "http://127.0.0.1:3002",
      requestTimeoutMs: 120_000,
      maxBodyBytes: 5_242_880,
      adminOrigin: "",
      apiOrigin: "",
    });

    const custom = loadConfig({
      ...baseEnv,
      PORT: "9090",
      FIRECRAWL_CLOUD_BASE_URL: "https://cloud.example.com///",
      ADMIN_ORIGIN: " https://admin.example.com/ ",
      API_ORIGIN: "https://api.example.com/",
      API_REQUEST_TIMEOUT_MS: "45000",
      API_MAX_BODY_BYTES: "1048576",
    });
    expect(custom).toMatchObject({
      port: 9090,
      cloudBaseUrl: "https://cloud.example.com",
      adminOrigin: "https://admin.example.com",
      apiOrigin: "https://api.example.com",
      requestTimeoutMs: 45_000,
      maxBodyBytes: 1_048_576,
    });
  });

  it("rejects malformed URLs, ports, encryption keys, and missing required auth fields", () => {
    expect(() => loadConfig({ ...baseEnv, DATABASE_URL: "" })).toThrow(/DATABASE_URL is required/);
    expect(() => loadConfig({ ...baseEnv, FIRECRAWL_KEYS_ENCRYPTION_KEY: "bad" })).toThrow(
      /must be a 64-character hex string/,
    );
    expect(() => loadConfig({ ...baseEnv, ADMIN_PASSWORD: "" })).toThrow(
      /ADMIN_PASSWORD is required/,
    );
    expect(() => loadConfig({ ...baseEnv, PORT: "0" })).toThrow();
    expect(() => loadConfig({ ...baseEnv, PORT: "abc" })).toThrow();
    expect(() => loadConfig({ ...baseEnv, FIRECRAWL_CLOUD_BASE_URL: "not-a-url" })).toThrow();
    expect(() => loadConfig({ ...baseEnv, REDIS_URL: "not-a-url" })).toThrow();
  });

  it("preserves Zod 3 URL acceptance and normalization across cloud, self-hosted, and Redis URLs", () => {
    // Nonbreaking-space-padded upstream URLs fail; outer ASCII whitespace on upstream URLs is preserved.
    expect(() =>
      loadConfig({ ...baseEnv, FIRECRAWL_CLOUD_BASE_URL: "\u00a0https://cloud.example.com/" }),
    ).toThrow();
    expect(() =>
      loadConfig({ ...baseEnv, FIRECRAWL_SELF_HOSTED_URL: "\u00a0http://self.example:3002/" }),
    ).toThrow();

    const spaced = loadConfig({
      ...baseEnv,
      FIRECRAWL_CLOUD_BASE_URL: " https://cloud.example.com/ ",
      FIRECRAWL_SELF_HOSTED_URL: " http://self.example:3002/ ",
      REDIS_URL: " redis://localhost:6379 ",
    });
    expect(spaced.cloudBaseUrl).toBe(" https://cloud.example.com/ ");
    expect(spaced.selfHostedBaseUrl).toBe(" http://self.example:3002/ ");
    expect(spaced.redisUrl).toBe("redis://localhost:6379");

    // Embedded tabs are not silently stripped.
    const tabbed = loadConfig({
      ...baseEnv,
      FIRECRAWL_CLOUD_BASE_URL: "https://cl\toud.example.com///",
      FIRECRAWL_SELF_HOSTED_URL: "http://se\tlf.example:3002/",
      REDIS_URL: "redis://local\thost:6379",
    });
    expect(tabbed.cloudBaseUrl).toBe("https://cl\toud.example.com");
    expect(tabbed.selfHostedBaseUrl).toBe("http://se\tlf.example:3002");
    expect(tabbed.redisUrl).toBe("redis://local\thost:6379");
  });

  it("preserves Zod 3 integer bounds (including 9007199254740992) and rejects fractional values", () => {
    const overMaxSafe = "9007199254740992";
    const parsed = loadConfig({
      ...baseEnv,
      PORT: overMaxSafe,
      API_REQUEST_TIMEOUT_MS: overMaxSafe,
      API_MAX_BODY_BYTES: overMaxSafe,
      SELF_HOSTED_BREAKER_FAILURE_THRESHOLD: overMaxSafe,
      SELF_HOSTED_BREAKER_COOLDOWN_MS: overMaxSafe,
    });
    expect(parsed.port).toBe(9007199254740992);
    expect(parsed.requestTimeoutMs).toBe(9007199254740992);
    expect(parsed.maxBodyBytes).toBe(9007199254740992);
    expect(parsed.selfHostedBreakerFailureThreshold).toBe(9007199254740992);
    expect(parsed.selfHostedBreakerCooldownMs).toBe(9007199254740992);

    const legacyAliases = loadConfig({
      ...baseEnv,
      GATEWAY_REQUEST_TIMEOUT_MS: overMaxSafe,
      GATEWAY_MAX_BODY_BYTES: overMaxSafe,
    });
    expect(legacyAliases.requestTimeoutMs).toBe(9007199254740992);
    expect(legacyAliases.maxBodyBytes).toBe(9007199254740992);

    // RESPONSE_CACHE_MAX_BYTES remains explicitly capped; fractional values fail everywhere.
    expect(() => loadConfig({ ...baseEnv, RESPONSE_CACHE_MAX_BYTES: overMaxSafe })).toThrow();
    for (const envPatch of [
      { PORT: "1.5" },
      { API_REQUEST_TIMEOUT_MS: "1.5" },
      { GATEWAY_REQUEST_TIMEOUT_MS: "1.5" },
      { API_MAX_BODY_BYTES: "1.5" },
      { GATEWAY_MAX_BODY_BYTES: "1.5" },
      { SELF_HOSTED_BREAKER_FAILURE_THRESHOLD: "1.5" },
      { SELF_HOSTED_BREAKER_COOLDOWN_MS: "1.5" },
      { RESPONSE_CACHE_MAX_BYTES: "1048576.5" },
    ]) {
      expect(() => loadConfig({ ...baseEnv, ...envPatch })).toThrow();
    }
  });

  describe("mixed-invalid startup diagnostics match Zod 3", () => {
    const mixedInvalidBase: NodeJS.ProcessEnv = {
      DATABASE_URL: baseEnv.DATABASE_URL,
      FIRECRAWL_KEYS_ENCRYPTION_KEY: baseEnv.FIRECRAWL_KEYS_ENCRYPTION_KEY,
      METRICS_TOKEN: "short",
      ADMIN_EMAIL: "",
      ADMIN_PASSWORD: "",
      SESSION_SECRET: "",
    };
    const appDiagnostics = [
      /METRICS_TOKEN must be at least 16 characters/,
      /ADMIN_EMAIL is required/,
      /ADMIN_PASSWORD is required/,
      /SESSION_SECRET is required/,
    ];

    it.each<[string, NodeJS.ProcessEnv]>([
      ["PORT=1e309", { PORT: "1e309" }],
      ["PORT=1.5", { PORT: "1.5" }],
      ["PORT=0", { PORT: "0" }],
      ["API_REQUEST_TIMEOUT_MS=1e309", { API_REQUEST_TIMEOUT_MS: "1e309" }],
      ["GATEWAY_REQUEST_TIMEOUT_MS=1e309", { GATEWAY_REQUEST_TIMEOUT_MS: "1e309" }],
      ["API_MAX_BODY_BYTES=1e309", { API_MAX_BODY_BYTES: "1e309" }],
      ["GATEWAY_MAX_BODY_BYTES=1e309", { GATEWAY_MAX_BODY_BYTES: "1e309" }],
      [
        "SELF_HOSTED_BREAKER_FAILURE_THRESHOLD=1e309",
        { SELF_HOSTED_BREAKER_FAILURE_THRESHOLD: "1e309" },
      ],
      ["SELF_HOSTED_BREAKER_FAILURE_THRESHOLD=-1", { SELF_HOSTED_BREAKER_FAILURE_THRESHOLD: "-1" }],
      ["SELF_HOSTED_BREAKER_COOLDOWN_MS=1e309", { SELF_HOSTED_BREAKER_COOLDOWN_MS: "1e309" }],
      ["RESPONSE_CACHE_MAX_BYTES=1e309", { RESPONSE_CACHE_MAX_BYTES: "1e309" }],
      ["RESPONSE_CACHE_MAX_BYTES=1000", { RESPONSE_CACHE_MAX_BYTES: "1000" }],
      ["REDIS_URL=bad", { REDIS_URL: "bad" }],
    ])("keeps app-authored auth and metrics diagnostics for %s", (_label, patch) => {
      let message = "";
      try {
        loadConfig({ ...mixedInvalidBase, ...patch });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).not.toBe("");
      for (const pattern of appDiagnostics) expect(message).toMatch(pattern);
    });

    it("shadows an invalid legacy alias when the primary API variable is valid", () => {
      const parsed = loadConfig({
        ...baseEnv,
        API_REQUEST_TIMEOUT_MS: "45000",
        GATEWAY_REQUEST_TIMEOUT_MS: "1e309",
        API_MAX_BODY_BYTES: "2097152",
        GATEWAY_MAX_BODY_BYTES: "abc",
      });
      expect(parsed.requestTimeoutMs).toBe(45_000);
      expect(parsed.maxBodyBytes).toBe(2_097_152);
    });

    it.each<[string, NodeJS.ProcessEnv]>([
      ["PORT=abc (NaN)", { PORT: "abc" }],
      ["API_REQUEST_TIMEOUT_MS=abc (NaN)", { API_REQUEST_TIMEOUT_MS: "abc" }],
      ["FIRECRAWL_CLOUD_BASE_URL=bad", { FIRECRAWL_CLOUD_BASE_URL: "bad" }],
      ["FIRECRAWL_SELF_HOSTED_URL=bad", { FIRECRAWL_SELF_HOSTED_URL: "bad" }],
    ])("suppresses object-level auth and metrics refinement on %s", (_label, patch) => {
      let message = "";
      try {
        loadConfig({ ...mixedInvalidBase, ...patch });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).not.toBe("");
      for (const pattern of appDiagnostics) expect(message).not.toMatch(pattern);
    });
  });
});

describe("FIRECRAWL_SELF_HOSTED_TOKEN", () => {
  it("is optional, trimmed, and unset when blank", () => {
    expect(loadConfig(baseEnv).selfHostedToken).toBe("");
    expect(loadConfig({ ...baseEnv, FIRECRAWL_SELF_HOSTED_TOKEN: "   " }).selfHostedToken).toBe("");
    expect(
      loadConfig({ ...baseEnv, FIRECRAWL_SELF_HOSTED_TOKEN: " 0123456789abcdef " }).selfHostedToken,
    ).toBe("0123456789abcdef");
  });

  it.each([
    "0123456789abcde",
    " 0123456789abcde ",
    "0123456789 abcdef",
    "0123456789\tabcdef",
    "0123456789\nabcdef",
    "0123456789abcdef\u0007",
    "0123456789abcdef\u00e9",
  ])("fails startup for the malformed value %j without printing it", (token) => {
    let message = "";
    try {
      loadConfig({ ...baseEnv, FIRECRAWL_SELF_HOSTED_TOKEN: token });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/FIRECRAWL_SELF_HOSTED_TOKEN/);
    expect(message).not.toContain("0123456789");
  });
});
