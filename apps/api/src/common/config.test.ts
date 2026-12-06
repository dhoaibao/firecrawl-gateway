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
});
