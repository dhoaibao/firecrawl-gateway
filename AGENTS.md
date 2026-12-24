<!-- b-init-managed:start -->

# Agent Instructions

## Repository Purpose

This Bun-workspace Turborepo ships an independently deployable NestJS/Fastify gateway API and root-hosted React/Vite admin dashboard for Firecrawl and PostgreSQL. `deploy/gateway/docker-compose.yml` runs the gateway's own PostgreSQL (`postgres` service, `postgres_data` volume) and `deploy/firecrawl-local/` is Firecrawl Local, the backend the code calls `self-hosted`: one container (`/v2` only, built from crates.io; Firecrawl Cloud stays external). `docker-publish.yml` deploys it and `.github/workflows/local-refresh.yml` rebuilds it weekly, both through `deploy/firecrawl-local/deploy.sh`. After changing `deploy.sh` or the Compose file there, run `test-deploy.sh start|env|refresh` (local Docker, stub images) and `smoke-test.sh` (real image); CI only validates the Compose file and runs shellcheck.

## Project Operating Guide

### Architecture and change map

- `apps/api/src/main.ts` and `apps/api/src/app.module.ts` bootstrap the long-running API, which runs on Bun in production, development, tests and CI (`bunfig.toml` makes package scripts use it). Gateway route handling and fallback policy belong in `apps/api/src/proxy/` and `apps/api/src/proxy/policy.ts`.
- API administration is split across `apps/api/src/auth/`, `api-keys/`, `settings/`, `audit/`, `credits/`, and `cron/`; shared runtime configuration is in `apps/api/src/common/config.ts`.
- Estimated-credit routing lives in `apps/api/src/credits/`; the optional `REDIS_URL` ledger store shares reservations across instances, otherwise key rotation is per-instance.
- PostgreSQL schema and migration history are canonical in `apps/api/prisma/schema.prisma` and `apps/api/prisma/migrations/`. Prisma manages global API keys, settings, audit logs, and rate-limit records.
- The root-hosted admin SPA lives in `apps/admin/src/`; follow `docs/DESIGN.md` for its design standard. Admin API requests remain under `/admin/api/*` on the API origin.
- Deployment: the root `Dockerfile` builds the `api` and `web` images, `.github/workflows/docker-publish.yml` publishes them to GHCR and deploys over SSH, and `deploy/gateway/` holds the server compose file (including PostgreSQL), nginx config, `.env.example`, and `deploy.sh`, which the workflow runs on the server: it replaces the gateway without stopping it, or stops it first when a migration is pending. After changing `deploy.sh`, `docker-compose.yml` or `web.nginx.conf` there, run the scenarios of `deploy/gateway/test-rollout.sh` (local Docker; CI only runs shellcheck on the scripts), unless the change only edits comments. The compose file builds the containers' `DATABASE_URL` from `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB`. Consult `RELEASING.md` for release and deployment checks.

### Canonical sources and required flows

- Root `package.json` and `turbo.json` own workspace scripts and task orchestration; the only workspace glob is `apps/*`. Edit source rather than generated Prisma clients or build outputs (`dist/`). A new environment variable must also be added to `turbo.json` `globalPassThroughEnv` and `.env.example`.
- The `.husky/pre-commit` hook runs `bun fmt --staged` and then `bun lint --staged`; it refuses a file that needs formatting and is only partly staged. Formatting, linting and type checking use Bun's built-ins (`bun fmt`, `bun lint`, `bun check`); the API build still compiles with `tsc`. Lint rules are in the root `bunfig.toml`, where any warning fails the run.
- Keep configuration examples in `.env.example`; runtime configuration is validated by `apps/api/src/common/config.ts`.
- After changing Prisma schema, generate the client with `bun run db:generate`. Apply migrations manually with `bun run db:migrate` only as an approved operational cutover. The API does not migrate at startup, but `.github/workflows/docker-publish.yml` applies pending migrations when it deploys `main`, so merging a migration is itself the cutover (gated by the `production` environment).
- API behavior and setup guidance belongs in `README.md`, `QUICKSTART.md`, `SELF_HOST.md`, and `apps/api/README.md`; dashboard UI guidance belongs in `docs/DESIGN.md`. Known follow-up work is listed in `docs/BACKLOG.md`; update it when you finish or defer an item.

### Project-specific boundaries

- Firecrawl Cloud is an external deployment prerequisite; Firecrawl Local comes from `deploy/firecrawl-local` and the gateway's PostgreSQL from `deploy/gateway`. Outside that Docker deployment (local development), `DATABASE_URL` points at any PostgreSQL you provide. Passing GitHub Actions checks (`.github/workflows/deploy.yml`) are not deployment evidence; deployment is `docker-publish.yml`, which runs those checks first.
- The post-baseline single-admin migration deletes existing users, virtual API keys, and audit logs before removing user ownership. It needs a migration-capable direct PostgreSQL connection; see `RELEASING.md` before merging or applying it.
- The API forwards request bodies as UTF-8, so it is intended for UTF-8 JSON rather than binary or Latin-1 payloads. Audit logs are stored only in PostgreSQL.
- Routing modes and Cloud requirements are decided in `apps/api/src/proxy/policy.ts`; sensitive headers, cookies, and private target URLs restrict fallback.

## Verification

Run applicable root checks (`apps/api` and `apps/admin` both have a `test` script, and the root `bun run test` runs both):

```bash
bun run typecheck
bun run build
bun run lint
bun run test
bun run format:check
```

<!-- b-init-managed:end -->
