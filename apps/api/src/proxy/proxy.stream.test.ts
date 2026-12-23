/**
 * Upstream responses that break after the client already has a status line. These need real
 * sockets on both sides: the failure is in how the client connection ends.
 */
import net from "node:net";
import zlib from "node:zlib";
import { Logger } from "@nestjs/common";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptSettingValue } from "../common/crypto";
import type { RequestWithContext } from "../common/types";
import { ProxyService } from "./proxy.service";

const ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const CLOUD_KEY = "fc_cloud_key_1234567890";
const PARTIAL = '{"success":true,"data":"partial';
const HEAD = "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n";
/** The chunk that ends a complete chunked response. */
const LAST_CHUNK = "0\r\n\r\n";

const chunk = (data: string) => `${Buffer.byteLength(data).toString(16)}\r\n${data}\r\n`;

const cleanups: Array<() => Promise<unknown> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

async function startUpstream(respond: (socket: net.Socket) => void) {
  const sockets: net.Socket[] = [];
  const server = net.createServer((socket) => {
    sockets.push(socket);
    socket.on("error", () => undefined);
    socket.once("data", () => respond(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const { port } = server.address() as net.AddressInfo;
  return { url: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`, sockets };
}

async function startGateway(upstreamUrl: string, backend: "self-hosted" | "cloud") {
  const logs: string[] = [];
  const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation((message: unknown) => {
    logs.push(String(message));
  });
  const metrics = {
    observeRequest: vi.fn(),
    recordCircuitTransition: vi.fn(),
    recordCircuitRejected: vi.fn(),
    recordResponseCache: vi.fn(),
  };
  const settings = {
    default_route_mode: { key: "default_route_mode", value: `${backend}-only` },
    firecrawl_api_keys: {
      key: "firecrawl_api_keys",
      value: encryptSettingValue(JSON.stringify([CLOUD_KEY]), ENCRYPTION_KEY),
    },
    response_cache_ttl_seconds: { key: "response_cache_ttl_seconds", value: "600" },
  };
  const config = {
    cloudBaseUrl: upstreamUrl,
    selfHostedBaseUrl: upstreamUrl,
    requestTimeoutMs: 300,
    maxBodyBytes: 1024 * 1024,
    selfHostedBreakerFailureThreshold: 3,
    selfHostedBreakerCooldownMs: 30_000,
    authEnabled: true,
    responseCacheMaxBytes: 1024 * 1024,
    firecrawlKeysEncryptionKey: ENCRYPTION_KEY,
  };
  const service = new ProxyService(
    config as never,
    { getSettings: vi.fn().mockResolvedValue(settings) } as never,
    {
      validateApiKey: vi.fn().mockResolvedValue({ id: "key-1" }),
      touchApiKey: vi.fn().mockResolvedValue(undefined),
    } as never,
    { appendAudit: vi.fn().mockResolvedValue(undefined) } as never,
    {
      reserve: vi.fn().mockResolvedValue({ key: CLOUD_KEY, keyId: "opaque-1", amount: 1 }),
      recordResponse: vi.fn().mockResolvedValue(undefined),
    } as never,
    metrics as never,
  );
  const app: FastifyInstance = Fastify({
    forceCloseConnections: true,
    logger: { level: "info", stream: { write: (line: string) => void logs.push(line) } },
    disableRequestLogging: true,
  });
  app.all("/v1/*", (request, reply) => service.handle(request as RequestWithContext, reply));
  await app.listen({ port: 0, host: "127.0.0.1" });
  cleanups.push(() => app.close());
  const { port } = app.server.address() as net.AddressInfo;
  return { port, logs, warn, metrics, config };
}

/** Sends one scrape and reads the raw bytes until the gateway closes the connection. */
function scrape(port: number, onData?: (socket: net.Socket) => void) {
  return new Promise<{ raw: string; closed: boolean }>((resolve) => {
    const body = JSON.stringify({ url: "https://example.com" });
    let raw = "";
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write(
        "POST /v1/scrape HTTP/1.1\r\nhost: gateway\r\nauthorization: Bearer fc_client\r\n" +
          `content-type: application/json\r\ncontent-length: ${body.length}\r\n` +
          `connection: close\r\n\r\n${body}`,
      );
    });
    const stillOpen = setTimeout(() => {
      socket.destroy();
      resolve({ raw, closed: false });
    }, 2_000);
    socket.on("data", (data) => {
      raw += data.toString("utf8");
      onData?.(socket);
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(stillOpen);
      resolve({ raw, closed: true });
    });
  });
}

/** Sends `response`, and hangs up once the gateway has had time to forward it. */
const sendThenHangUp = (response: string) => (socket: net.Socket) => {
  socket.write(response);
  setTimeout(() => socket.end(), 50);
};

const breaks = {
  "a disconnect before content-length": {
    respond: sendThenHangUp(`${HEAD}content-length: 1000\r\n\r\n${PARTIAL}`),
    code: /ECONNRESET|UND_ERR_SOCKET/,
  },
  "a disconnect before the last chunk": {
    respond: sendThenHangUp(`${HEAD}transfer-encoding: chunked\r\n\r\n${chunk(PARTIAL)}`),
    code: /ECONNRESET|UND_ERR_SOCKET/,
  },
  "a stall past the request timeout": {
    respond: (socket: net.Socket) =>
      void socket.write(`${HEAD}transfer-encoding: chunked\r\n\r\n${chunk(PARTIAL)}`),
    code: /TIMEOUT/,
  },
};

describe.each(["self-hosted", "cloud"] as const)("a broken %s response", (backend) => {
  it.each(Object.entries(breaks))(
    "closes the client connection without a normal end after %s",
    async (_label, { respond, code }) => {
      const upstream = await startUpstream(respond);
      const gateway = await startGateway(upstream.url, backend);

      const { raw, closed } = await scrape(gateway.port);

      expect(closed).toBe(true);
      expect(raw).toContain("200 OK");
      expect(raw).toContain(PARTIAL);
      expect(raw.endsWith(LAST_CHUNK)).toBe(false);
      expect(gateway.warn).toHaveBeenCalledTimes(1);
      expect(String(gateway.warn.mock.calls[0][0])).toContain(backend);
      expect(String(gateway.warn.mock.calls[0][0])).toMatch(code);
      expect(gateway.logs.join("\n")).not.toContain(upstream.host);
      expect(gateway.metrics.recordResponseCache).not.toHaveBeenCalledWith("store");
    },
  );
});

describe("an upstream that drops the connection along with its first bytes", () => {
  // The gateway may not have read any of the body yet, so not even a status line is promised.
  it("leaves the client without a normal end", async () => {
    const upstream = await startUpstream((socket) =>
      socket.end(`${HEAD}content-length: 1000\r\n\r\n${PARTIAL}`),
    );
    const gateway = await startGateway(upstream.url, "self-hosted");

    const { raw, closed } = await scrape(gateway.port);

    expect(closed).toBe(true);
    expect(raw.endsWith(LAST_CHUNK)).toBe(false);
    expect(gateway.logs.join("\n")).not.toContain(upstream.host);
  });
});

describe("an intact stream", () => {
  it("still ends normally", async () => {
    const complete = '{"success":true}';
    const upstream = await startUpstream((socket) =>
      socket.end(`${HEAD}content-length: ${complete.length}\r\n\r\n${complete}`),
    );
    const gateway = await startGateway(upstream.url, "self-hosted");

    const { raw, closed } = await scrape(gateway.port);

    expect(closed).toBe(true);
    expect(raw).toContain(complete);
    expect(raw.endsWith(LAST_CHUNK)).toBe(true);
    expect(gateway.warn).not.toHaveBeenCalled();
  });

  // A sync flush makes the gzip bytes decodable without ever finishing the stream.
  const flushedGzip = zlib.gzipSync(PARTIAL, { finishFlush: zlib.constants.Z_SYNC_FLUSH });

  it.each([
    ["plain", "", Buffer.from(PARTIAL)],
    ["gzip", "content-encoding: gzip\r\n", flushedGzip],
  ])(
    "is cancelled, without an upstream warning, when the client goes away (%s)",
    async (_label, header, body) => {
      const upstream = await startUpstream((socket) => {
        socket.write(`${HEAD}${header}transfer-encoding: chunked\r\n\r\n`);
        socket.write(`${body.length.toString(16)}\r\n`);
        socket.write(body);
        socket.write("\r\n");
      });
      const gateway = await startGateway(upstream.url, "self-hosted");
      // Longer than the wait below, so only the client leaving can end the upstream transfer.
      gateway.config.requestTimeoutMs = 60_000;

      await scrape(gateway.port, (client) => client.destroy());

      await vi.waitFor(() => expect(upstream.sockets[0].destroyed).toBe(true), { timeout: 2_000 });
      expect(gateway.warn).not.toHaveBeenCalled();
    },
  );
});
