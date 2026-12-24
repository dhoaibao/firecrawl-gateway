import { BlockList, isIP } from "node:net";
import { z } from "zod";

// Unset or blank means the default (true). Blank must never read as false: a bare `AUTH_ENABLED=`
// line would otherwise silently turn authentication off.
const boolFromEnv = z.preprocess((value) => {
  if (value === undefined) return true;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === "") return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  return value;
}, z.boolean());

const CIDR_PREFIX_RE = /^(0|[1-9]\d*)$/;

function isValidTrustProxyEntry(entry: string): boolean {
  // Reject IPv6 zone-scoped literals (%eth0, %en0.1): node:net.BlockList ignores zone
  // boundaries, so scoped trust cannot be enforced per-interface.
  if (entry.includes("%")) return false;
  const slashIndex = entry.indexOf("/");
  if (slashIndex === -1) return isIP(entry) !== 0;
  if (entry.indexOf("/", slashIndex + 1) !== -1) return false;
  const address = entry.slice(0, slashIndex);
  const prefixText = entry.slice(slashIndex + 1);
  if (!CIDR_PREFIX_RE.test(prefixText)) return false;
  const prefix = Number(prefixText);
  const version = isIP(address);
  if (version === 4) return prefix >= 0 && prefix <= 32;
  if (version === 6) return prefix >= 0 && prefix <= 128;
  return false;
}

/**
 * Compiles `config.trustProxy` for Fastify using `node:net.BlockList` for IP/CIDR
 * lists so both configured entries and incoming socket/forwarded addresses follow
 * exact OS/libuv IPv4/IPv6 semantics (avoiding @fastify/proxy-addr's ::a.b.c.d quirk).
 */
export function compileTrustProxy(
  trustProxy: boolean | string[],
): boolean | ((address: string) => boolean) {
  if (typeof trustProxy === "boolean") return trustProxy;
  const blockList = new BlockList();
  for (const entry of trustProxy) {
    const slashIndex = entry.indexOf("/");
    if (slashIndex === -1) {
      blockList.addAddress(entry, isIP(entry) === 6 ? "ipv6" : "ipv4");
    } else {
      const address = entry.slice(0, slashIndex);
      const prefix = Number(entry.slice(slashIndex + 1));
      blockList.addSubnet(address, prefix, isIP(address) === 6 ? "ipv6" : "ipv4");
    }
  }
  return (address: string): boolean => {
    if (!address || address.includes("%")) return false;
    const version = isIP(address);
    if (version === 4) return blockList.check(address, "ipv4");
    if (version === 6) return blockList.check(address, "ipv6");
    return false;
  };
}

// Unlike `boolFromEnv`, unset means off, and an unrecognized value fails startup: a typo or
// a hop count must not silently leave every client sharing the reverse proxy's address.
const trustProxyFromEnv = z.preprocess(
  (value) => {
    if (value === undefined) return false;
    const raw = String(value).trim();
    const normalized = raw.toLowerCase();
    if (["", "false", "0", "no", "off"].includes(normalized)) return false;
    if (["true", "1", "yes", "on"].includes(normalized)) return true;
    const entries = raw.split(",").map((entry) => entry.trim());
    if (
      entries.length > 0 &&
      entries.every((entry) => entry.length > 0 && isValidTrustProxyEntry(entry))
    ) {
      return entries;
    }
    return value;
  },
  z.custom<boolean | string[]>(
    (parsed) => typeof parsed === "boolean" || (Array.isArray(parsed) && parsed.length > 0),
    {
      message: "TRUST_PROXY must be a boolean or a comma-separated list of IP/CIDR entries",
    },
  ),
);

const optionalOrigin = z.preprocess((value) => {
  if (!value || String(value).trim() === "") return "";
  return String(value).trim().replace(/\/$/, "");
}, z.string());

function isValidUrl(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

const urlString = z.string().refine(
  isValidUrl,
  // Abort so .transform()/.superRefine() behavior matches Zod 3's invalid URL handling.
  { abort: true, message: "Invalid url" },
);

function coercedInt(bound: (schema: z.ZodType<number>) => z.ZodType<number>, defaultValue: number) {
  // Zod 4 rejects Infinity as invalid_type (aborting superRefine) and enforces safe integers
  // on .int(); replicate Zod 3's Number.isInteger + non-aborting not_finite semantics.
  const base = z
    .custom<number>((value) => typeof value === "number" && !Number.isNaN(value), {
      abort: true,
      message: "Invalid input: expected number, received NaN",
    })
    .refine(Number.isFinite, { message: "Number must be finite" })
    .refine(Number.isInteger, { message: "Expected integer, received float" });
  return z.preprocess(
    (value) => (value === undefined ? undefined : Number(value)),
    bound(base).default(defaultValue),
  );
}

const optionalRedisUrl = z.preprocess(
  (value) => {
    if (!value || String(value).trim() === "") return "";
    return String(value).trim();
  },
  // Keep non-aborting so malformed REDIS_URL matches Zod 3 by letting superRefine report
  // auth and metrics diagnostics too.
  z.string().refine((value) => value === "" || isValidUrl(value), { message: "Invalid url" }),
);

const MIN_METRICS_TOKEN_LENGTH = 16;

// Printable ASCII without whitespace, so a malformed token fails startup instead of failing
// every self-hosted request. Non-aborting, like `optionalRedisUrl`.
const optionalSelfHostedToken = z.preprocess(
  (value) => (value ? String(value).trim() : ""),
  z.string().refine((value) => value === "" || /^[!-~]{16,}$/.test(value), {
    message:
      "FIRECRAWL_SELF_HOSTED_TOKEN must be at least 16 printable ASCII characters without whitespace",
  }),
);

export const configSchema = z
  .object({
    port: coercedInt((s) => s.refine((n) => n > 0, "Number must be greater than 0"), 8080),
    cloudBaseUrl: urlString
      .default("https://api.firecrawl.dev")
      .transform((value) => value.replace(/\/+$/, "")),
    // The self-hosted backend. 3002 is upstream Firecrawl's port; deploy/firecrawl-local publishes
    // on 3012.
    selfHostedBaseUrl: urlString
      .default("http://127.0.0.1:3002")
      .transform((value) => value.replace(/\/+$/, "")),
    // Bearer token sent to the self-hosted backend only; blank sends none.
    selfHostedToken: optionalSelfHostedToken,
    requestTimeoutMs: coercedInt(
      (s) => s.refine((n) => n > 0, "Number must be greater than 0"),
      120_000,
    ),
    // Consecutive self-hosted failures (network error, 502/503/504) that open the
    // circuit breaker; 0 disables it. The circuit stays open for the cooldown.
    selfHostedBreakerFailureThreshold: coercedInt(
      (s) => s.refine((n) => n >= 0, "Number must be greater than or equal to 0"),
      5,
    ),
    selfHostedBreakerCooldownMs: coercedInt(
      (s) => s.refine((n) => n > 0, "Number must be greater than 0"),
      30_000,
    ),
    maxBodyBytes: coercedInt(
      (s) => s.refine((n) => n > 0, "Number must be greater than 0"),
      5_242_880,
    ),
    authEnabled: boolFromEnv.default(true),
    databaseUrl: z.string().min(1, "DATABASE_URL is required"),
    sessionSecret: z.string().default(""),
    // Unset follows NODE_ENV: the session cookie is Secure only in production.
    sessionSecure: z.preprocess((value) => {
      const normalized = String(value ?? "")
        .trim()
        .toLowerCase();
      if (["false", "0", "no", "off"].includes(normalized)) return false;
      if (["true", "1", "yes", "on"].includes(normalized)) return true;
      return undefined;
    }, z.boolean().optional()),
    firecrawlKeysEncryptionKey: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, "must be a 64-character hex string"),
    adminEmail: z.string().default(""),
    adminPassword: z.string().default(""),
    adminOrigin: optionalOrigin,
    apiOrigin: optionalOrigin,
    trustProxy: trustProxyFromEnv,
    // Only read to default the session cookie's Secure flag (see `sessionSecure`).
    nodeEnv: z.string().default(""),
    logLevel: z.string().default("info"),
    cronSecret: z.string().default(""),
    // Bearer token for GET /admin/api/metrics; unset disables the endpoint (404).
    metricsToken: z.string().default(""),
    // Memory bound of the response cache. Its TTL (and whether it is on at all) is the
    // `response_cache_ttl_seconds` setting on the admin Configure page.
    responseCacheMaxBytes: coercedInt(
      (s) =>
        s.refine(
          (n) => n >= 1_048_576 && n <= 2_147_483_647,
          "RESPONSE_CACHE_MAX_BYTES must be between 1048576 and 2147483647",
        ),
      67_108_864,
    ),
    redisUrl: optionalRedisUrl,
  })
  .superRefine((value, context) => {
    if (value.metricsToken && value.metricsToken.length < MIN_METRICS_TOKEN_LENGTH)
      context.addIssue({
        code: "custom",
        path: ["metricsToken"],
        message: `METRICS_TOKEN must be at least ${MIN_METRICS_TOKEN_LENGTH} characters`,
      });
    if (!value.authEnabled) return;
    if (!value.adminEmail.trim())
      context.addIssue({
        code: "custom",
        path: ["adminEmail"],
        message: "ADMIN_EMAIL is required when AUTH_ENABLED=true",
      });
    if (!value.adminPassword)
      context.addIssue({
        code: "custom",
        path: ["adminPassword"],
        message: "ADMIN_PASSWORD is required when AUTH_ENABLED=true",
      });
    if (!value.sessionSecret.trim())
      context.addIssue({
        code: "custom",
        path: ["sessionSecret"],
        message: "SESSION_SECRET is required when AUTH_ENABLED=true",
      });
  });

export type ApiConfig = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return configSchema.parse({
    port: env.PORT,
    cloudBaseUrl: env.FIRECRAWL_CLOUD_BASE_URL,
    selfHostedBaseUrl: env.FIRECRAWL_SELF_HOSTED_URL,
    selfHostedToken: env.FIRECRAWL_SELF_HOSTED_TOKEN,
    requestTimeoutMs: env.API_REQUEST_TIMEOUT_MS ?? env.GATEWAY_REQUEST_TIMEOUT_MS,
    selfHostedBreakerFailureThreshold: env.SELF_HOSTED_BREAKER_FAILURE_THRESHOLD,
    selfHostedBreakerCooldownMs: env.SELF_HOSTED_BREAKER_COOLDOWN_MS,
    maxBodyBytes: env.API_MAX_BODY_BYTES ?? env.GATEWAY_MAX_BODY_BYTES,
    authEnabled: env.AUTH_ENABLED,
    databaseUrl: env.DATABASE_URL,
    sessionSecret: env.SESSION_SECRET,
    sessionSecure: env.SESSION_SECURE,
    firecrawlKeysEncryptionKey: env.FIRECRAWL_KEYS_ENCRYPTION_KEY,
    adminEmail: env.ADMIN_EMAIL,
    adminPassword: env.ADMIN_PASSWORD,
    adminOrigin: env.ADMIN_ORIGIN,
    apiOrigin: env.API_ORIGIN,
    trustProxy: env.TRUST_PROXY,
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
    cronSecret: env.CRON_SECRET,
    metricsToken: env.METRICS_TOKEN,
    responseCacheMaxBytes: env.RESPONSE_CACHE_MAX_BYTES,
    redisUrl: env.REDIS_URL,
  });
}
