/**
 * Compressed upstream bodies, fetched from a real server so the runtime's own `fetch` is in play.
 * The truncation cases run on Bun only: Node's `fetch` still decompresses itself and, like Bun's,
 * passes a cut body off as complete.
 */
import crypto from "node:crypto";
import http from "node:http";
import net from "node:net";
import { Writable } from "node:stream";
import zlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptSettingValue } from "../common/crypto";
import type { RequestWithContext } from "../common/types";
import { ProxyService } from "./proxy.service";

const ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const CLOUD_KEY = "fc_cloud_key_1234567890";
const onBun = Boolean(process.versions.bun);
// Large and hard to compress, so decompression spans many chunks in both directions.
const PAYLOAD = JSON.stringify({
  success: true,
  data: crypto.randomBytes(512 * 1024).toString("base64"),
});

const encoders: Record<string, (body: string) => Buffer> = {
  gzip: (body) => zlib.gzipSync(body),
  deflate: (body) => zlib.deflateSync(body),
  br: (body) => zlib.brotliCompressSync(body),
  zstd: (body) => zlib.zstdCompressSync(body),
};
// Node 22's `fetch` cannot decompress zstd, so the gateway only handles it on Bun.
const encodings = onBun ? ["gzip", "deflate", "br", "zstd"] : ["gzip", "deflate", "br"];

const servers: http.Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** Runs one scrape against an upstream answering with exactly these bytes, properly framed. */
async function scrape(
  encoding: string,
  wireBody: Buffer,
  status = 200,
  clientHeaders: Record<string, string> = {},
) {
  const upstreamHeaders: http.IncomingHttpHeaders[] = [];
  const server = http.createServer((request, response) => {
    upstreamHeaders.push(request.headers);
    response.writeHead(status, {
      "content-type": "application/json",
      "content-encoding": encoding,
      "content-length": String(wireBody.length),
    });
    response.end(wireBody);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const upstream = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;

  const metrics = {
    observeRequest: vi.fn(),
    recordCircuitTransition: vi.fn(),
    recordCircuitRejected: vi.fn(),
    recordResponseCache: vi.fn(),
  };
  const settings = {
    default_route_mode: { key: "default_route_mode", value: "cloud-only" },
    firecrawl_api_keys: {
      key: "firecrawl_api_keys",
      value: encryptSettingValue(JSON.stringify([CLOUD_KEY]), ENCRYPTION_KEY),
    },
    response_cache_ttl_seconds: { key: "response_cache_ttl_seconds", value: "600" },
  };
  const credits = {
    reserve: vi
      .fn()
      .mockResolvedValueOnce({ key: CLOUD_KEY, keyId: "opaque-1", amount: 1 })
      .mockResolvedValue(null),
    recordResponse: vi.fn().mockResolvedValue(undefined),
  };
  const service = new ProxyService(
    {
      cloudBaseUrl: upstream,
      selfHostedBaseUrl: upstream,
      requestTimeoutMs: 5_000,
      maxBodyBytes: 1024 * 1024,
      selfHostedBreakerFailureThreshold: 3,
      selfHostedBreakerCooldownMs: 30_000,
      authEnabled: true,
      responseCacheMaxBytes: 8 * 1024 * 1024,
      firecrawlKeysEncryptionKey: ENCRYPTION_KEY,
    } as never,
    { getSettings: vi.fn().mockResolvedValue(settings) } as never,
    {
      validateApiKey: vi.fn().mockResolvedValue({ id: "key-1" }),
      touchApiKey: vi.fn().mockResolvedValue(undefined),
    } as never,
    { appendAudit: vi.fn().mockResolvedValue(undefined) } as never,
    credits as never,
    metrics as never,
  );

  const received: Buffer[] = [];
  const raw = Object.assign(
    new Writable({
      write(chunk: Buffer, _encoding, callback) {
        received.push(chunk);
        callback();
      },
    }),
    { writeHead: vi.fn() },
  );
  const reply = {
    code: vi.fn(() => reply),
    headers: vi.fn(() => reply),
    send: vi.fn((_body: Buffer) => reply),
    hijack: vi.fn(),
    getHeaders: () => ({}),
    raw,
  };
  const request = {
    method: "POST",
    raw: { url: "/v1/scrape" },
    url: "/v1/scrape",
    headers: {
      authorization: "Bearer fc_client",
      "content-type": "application/json",
      ...clientHeaders,
    },
    body: { url: "https://example.com" },
    requestId: "request-1",
  } as unknown as RequestWithContext;

  await service.handle(request, reply as never);
  const streamed = () => Buffer.concat(received).toString("utf8");
  return { reply, raw, metrics, credits, upstreamHeaders, streamed };
}

const stored = (metrics: { recordResponseCache: ReturnType<typeof vi.fn> }) =>
  metrics.recordResponseCache.mock.calls.some(([result]) => result === "store");

describe("a complete compressed upstream body", () => {
  it.each(encodings)("arrives decoded in full and is cached (%s)", async (encoding) => {
    const { raw, metrics, streamed } = await scrape(encoding, encoders[encoding](PAYLOAD));

    expect(raw.writableFinished).toBe(true);
    expect(streamed()).toBe(PAYLOAD);
    await vi.waitFor(() => expect(stored(metrics)).toBe(true));
  });

  it.each([
    ["x-gzip", zlib.gzipSync(PAYLOAD), PAYLOAD],
    ["deflate", zlib.deflateRawSync(PAYLOAD), PAYLOAD],
    ["gzip", Buffer.concat([zlib.gzipSync("ab"), zlib.gzipSync("cd")]), "abcd"],
    ["gzip", Buffer.alloc(0), ""],
    ["identity", Buffer.from(PAYLOAD), PAYLOAD],
  ])("keeps decoding what fetch decoded before (%s)", async (encoding, wireBody, expected) => {
    const { raw, streamed } = await scrape(encoding, wireBody);

    expect(raw.writableFinished).toBe(true);
    expect(streamed()).toBe(expected);
  });

  it.each(encodings)("arrives decoded on a buffered error response (%s)", async (encoding) => {
    const body = '{"success":false,"error":"nope"}';
    const { reply } = await scrape(encoding, encoders[encoding](body), 422);

    expect(reply.code).toHaveBeenCalledWith(422);
    expect(String(reply.send.mock.calls[0][0])).toBe(body);
  });
});

describe("the accept-encoding sent upstream", () => {
  const body = zlib.gzipSync(PAYLOAD);

  it("asks for compression when the client does not", async () => {
    const { upstreamHeaders } = await scrape("gzip", body);

    expect(upstreamHeaders[0]["accept-encoding"]).toContain("gzip");
  });

  it("forwards the client's own value unchanged", async () => {
    const { upstreamHeaders } = await scrape("gzip", body, 200, { "accept-encoding": "br" });

    expect(upstreamHeaders[0]["accept-encoding"]).toBe("br");
  });
});

describe.runIf(onBun)("a compressed upstream body cut short", () => {
  const cuts = ["gzip", "deflate", "br", "zstd"].map(
    (encoding) => [`${encoding}, half`, encoding, (body: Buffer) => body.length >> 1] as const,
  );

  it.each([
    ...cuts,
    ["gzip, trailer only", "gzip", (body: Buffer) => body.length - 8] as const,
    ["deflate, checksum only", "deflate", (body: Buffer) => body.length - 4] as const,
  ])("does not end normally and is not cached (%s)", async (_label, encoding, keep) => {
    const whole = encoders[encoding](PAYLOAD);

    const { raw, metrics } = await scrape(encoding, whole.subarray(0, keep(whole)));
    // Give the cache collector a chance to (not) store.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(raw.destroyed).toBe(true);
    expect(raw.writableFinished).toBe(false);
    expect(stored(metrics)).toBe(false);
  });

  it.each(["gzip", "deflate", "br", "zstd"])(
    "turns an error response into a gateway 502 (%s)",
    async (encoding) => {
      const whole = encoders[encoding]('{"success":false,"error":"nope"}');

      const { reply } = await scrape(encoding, whole.subarray(0, whole.length >> 1), 422);

      expect(reply.code).toHaveBeenCalledWith(502);
      expect(JSON.parse(String(reply.send.mock.calls[0][0]))).toEqual({
        success: false,
        error: "Gateway upstream request failed",
      });
    },
  );

  it("answers 502 for a cut 429 without trying another Cloud key", async () => {
    const whole = zlib.gzipSync('{"success":false,"error":"rate limited"}');

    const { reply, credits } = await scrape("gzip", whole.subarray(0, whole.length >> 1), 429);

    expect(reply.code).toHaveBeenCalledWith(502);
    expect(credits.reserve).toHaveBeenCalledTimes(1);
  });
});
