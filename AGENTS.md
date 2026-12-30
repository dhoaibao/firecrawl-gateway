<!-- b-init-managed:start -->

# Agent Instructions

## Repository Purpose

This Bun-workspace Turborepo ships a self-hosted gateway for Firecrawl: a NestJS/Fastify API and a root-hosted React/Vite admin dashboard, backed by PostgreSQL. It also ships Firecrawl Local, the backend the code calls `self-hosted`.

## Project Operating Guide

### Architecture and change map

- `apps/api/src/main.ts` and `apps/api/src/app.module.ts` bootstrap the long-running API, which runs on Bun in production, development, tests and CI (`bunfig.toml` makes package scripts use it).
- Gateway route handling and fallback policy belong in `apps/api/src/proxy/` and `apps/api/src/proxy/policy.ts`.
- API administration is split across `apps/api/src/auth/`, `api-keys/`, `settings/`, `audit/`, `credits/` and `cron/`. Health, metrics and alerts are in `health/`, `metrics/` and `alerts/`. Runtime configuration is validated by `apps/api/src/common/config.ts`.
- Estimated-credit routing lives in `apps/api/src/credits/`. The optional `REDIS_URL` ledger store shares reservations across instances; without it, key rotation is per instance.
- `apps/api/prisma/schema.prisma` and `apps/api/prisma/migrations/` are canonical for the database: API keys, settings, audit logs and rate-limit records.
- The admin SPA lives in `apps/admin/src/`; follow `docs/DESIGN.md` for its design standard. Admin API requests stay under `/admin/api/*` on the API origin.
- The root `Dockerfile` builds the `api` and `web` images. `.github/workflows/docker-publish.yml` publishes them to GHCR and deploys them over SSH.
- `deploy/gateway/` holds the server Compose file (with its own PostgreSQL), nginx config, `.env.example` and `deploy.sh`, which replaces the gateway without stopping it, or stops it first when a migration is pending.
- `deploy/firecrawl-local/` is Firecrawl Local: one container, `/v2` only, built from crates.io. `docker-publish.yml` deploys it and `.github/workflows/local-refresh.yml` rebuilds it weekly, both through its `deploy.sh`.

### Canonical sources and required flows

- Root `package.json` and `turbo.json` own workspace scripts and task orchestration; the only workspace glob is `apps/*`. Edit source, not the generated Prisma client or `dist/` output.
- A new environment variable must also be added to `turbo.json` `globalPassThroughEnv` and `.env.example`, and to `deploy/gateway/.env.example` when a server can set it.
- After changing the Prisma schema, run `bun run db:generate`. The API does not migrate at startup, but the deploy applies pending migrations, so merging a migration to `main` is the production cutover. Run `bun run db:migrate` only as an approved operation.
- `.husky/pre-commit` formats and lints staged files. Formatting, linting and type checking use Bun's built-ins; the API build still compiles with `tsc`. Lint rules are in the root `bunfig.toml`, where any warning fails the run.
- Record notable changes under `[Unreleased]` in `CHANGELOG.md`. Release and deployment checks are in `RELEASING.md`.

### Project-specific boundaries

- Firecrawl Cloud is an external prerequisite. Outside the Docker deployment, `DATABASE_URL` points at any PostgreSQL you provide; inside it, the Compose file builds that URL from the `POSTGRES_*` values.
- Passing CI (`.github/workflows/deploy.yml`, which despite its name deploys nothing) is not deployment evidence.
- The post-baseline single-admin migration deletes existing users, virtual API keys and audit logs. It needs a migration-capable direct PostgreSQL connection; read `RELEASING.md` before merging or applying it.
- The API forwards request bodies as UTF-8, so it is meant for UTF-8 JSON, not binary or Latin-1 payloads. Audit logs are stored only in PostgreSQL.
- Routing modes and Cloud requirements are decided in `apps/api/src/proxy/policy.ts`; sensitive headers, cookies and private target URLs restrict fallback.

### Documentation

- Read [`docs/README.md`](docs/README.md) before creating or updating a doc under `docs/`.
- API behavior and setup guidance belongs in `README.md`, `QUICKSTART.md`, `SELF_HOST.md` and `apps/api/README.md`.
- Open and deferred work is in `docs/backlog/`; update it when you finish or defer an item.

## Verification

Run the applicable root checks (`bun run test` covers `apps/api` and `apps/admin`):

```bash
bun run typecheck
bun run lint
bun run format:check
bun run test
bun run build
```

Additional checks for specific changes:

- **Prisma migrations:** `bun run --cwd apps/api test:migration`, with `MIGRATION_TEST_DATABASE_URL` pointing at a disposable `gateway_migration_test` database on `127.0.0.1`. Never a real database.
- **Deploy scripts:** `shellcheck deploy/gateway/deploy.sh deploy/gateway/test-rollout.sh deploy/firecrawl-local/deploy.sh deploy/firecrawl-local/test-deploy.sh`.
- **`deploy.sh`, `docker-compose.yml` or `web.nginx.conf` in `deploy/gateway/`** (skip for comment-only edits): the `deploy/gateway/test-rollout.sh roll|broken|migrate|rollback|recover|drop|switch` scenarios. Needs Docker, Bun and curl; CI does not run them.
- **`deploy.sh` or the Compose file in `deploy/firecrawl-local/`:** `deploy/firecrawl-local/test-deploy.sh start|env|refresh` (Docker, stub images) and `deploy/firecrawl-local/smoke-test.sh` (real image; also needs curl, jq, openssl and internet). CI runs neither.

<!-- b-init-managed:end -->
