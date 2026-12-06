import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import cookie from "@fastify/cookie";
import type { FastifyReply, FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rawBody from "fastify-raw-body";
import { AppModule } from "./app.module";
import { compileTrustProxy, loadConfig } from "./common/config";
import { RateLimitMiddleware } from "./common/rate-limit.middleware";
import { randomUUID } from "node:crypto";

export async function createApp(): Promise<NestFastifyApplication> {
  const config = loadConfig();
  const adapter = new FastifyAdapter({
    bodyLimit: config.maxBodyBytes,
    trustProxy: compileTrustProxy(config.trustProxy),
    logger: { level: config.logLevel },
  });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    bufferLogs: true,
  });
  const fastify = app.getHttpAdapter().getInstance();
  type FastifyRegisterPlugin = Parameters<typeof fastify.register>[0];
  fastify.addHook("onRequest", (request, reply, done) => {
    const requestId = String(request.headers["x-request-id"] || randomUUID());
    (request as typeof request & { requestId: string }).requestId = requestId;
    reply.header("x-request-id", requestId);
    done();
  });
  await fastify.register(cookie as unknown as FastifyRegisterPlugin);
  await fastify.register(rawBody as unknown as FastifyRegisterPlugin, {
    field: "rawBody",
    global: true,
    encoding: "utf8",
    runFirst: true,
  });
  const allowedOrigins = [config.adminOrigin, config.apiOrigin].filter(Boolean);
  await fastify.register(cors as unknown as FastifyRegisterPlugin, {
    origin: allowedOrigins.length ? allowedOrigins : false,
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  });
  await fastify.register(helmet as unknown as FastifyRegisterPlugin);
  const rateLimiter = app.get(RateLimitMiddleware);
  // The cast bridges a duplicate fastify type copy (the cookie plugin's) only.
  fastify.addHook("onRequest", (request, reply) =>
    rateLimiter.handle(request as unknown as FastifyRequest, reply as unknown as FastifyReply),
  );
  await app.init();
  const handled = config.authEnabled
    ? "/v1/*, /v2/*, /health, /ready, and /admin"
    : "/v1/*, /v2/*, /health, and /ready";
  fastify.route({
    method: ["GET", "HEAD", "TRACE", "DELETE", "PATCH", "PUT", "POST", "QUERY"],
    url: "/*",
    handler: (_request, reply) =>
      reply.code(404).send({ success: false, error: `Only ${handled} are handled.` }),
  });
  await fastify.ready();
  return app;
}

// Nest's close() destroys modules (Prisma, Redis) before it closes the HTTP server, so
// drain in-flight proxied requests first and only then tear the modules down.
export async function drainAndClose(app: NestFastifyApplication): Promise<void> {
  await app.getHttpAdapter().close();
  await app.close();
}

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const app = await createApp();
  await app.listen(config.port, "0.0.0.0");
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    // Exit before the container runtime's SIGKILL (stop_grace_period in deploy/gateway).
    setTimeout(() => process.exit(1), config.requestTimeoutMs + 5_000).unref();
    drainAndClose(app).then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

if (require.main === module) void bootstrap();
