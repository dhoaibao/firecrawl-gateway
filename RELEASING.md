# Releasing

This document is a lightweight checklist for an authorized maintainer preparing a version. It does not assert that any version has been released, tagged, or deployed. Keep [`CHANGELOG.md`](CHANGELOG.md) honest: do not move an item out of `Unreleased` until the corresponding change is actually ready to publish.

## Release boundary

- The repository contains two independently deployable apps: `apps/api` (server that production runs on Bun) and `apps/admin` (static SPA).
- `deploy.yml` runs CI (typecheck, lint, format check, test, build) for pull requests. `docker-publish.yml` runs the same checks on pushes to `main` and, only if they pass, builds and publishes the images to GHCR and deploys them over SSH with `deploy/gateway/deploy.sh`, which applies pending Prisma migrations. A manual rollback re-run with an earlier tag skips the checks. Neither publishes GitHub releases.
- Firecrawl Cloud is an external service. A repository release does not create or upgrade it. The deploy workflow recreates Firecrawl Local from `deploy/firecrawl-local` only when its image, compose file or the `FIRECRAWL_LOCAL_ENV_FILE` secret changed, and the weekly refresh when its Debian packages changed (see [`SELF_HOST.md`](SELF_HOST.md)). The gateway's PostgreSQL runs in the `deploy/gateway` stack; a deploy keeps its `postgres_data` volume and does not change its major version.

## Prepare the release

- Confirm the intended scope from the reviewed changes and preserve unrelated work.
- Run the required check and the relevant local checks:

  ```bash
  bun run typecheck
  bun run build
  bun run lint
  bun run test
  bun run format:check
  git diff --check
  ```

  To also run the PostgreSQL migration smoke test locally (as `deploy.yml` does in CI against a disposable `postgres:17-alpine` service), point `MIGRATION_TEST_DATABASE_URL` at a disposable loopback `gateway_migration_test` database and run `bun run --cwd apps/api test:migration`; never point it at a real database. If a check is not relevant or cannot run in the release environment, record that fact rather than implying it passed.

- Update `CHANGELOG.md` by changing `## [Unreleased]` to a verified version heading such as `## [X.Y.Z] - YYYY-MM-DD`, keeping only changes included in that version, then add a fresh empty `Unreleased` section above it.
- Decide the version deliberately. If package manifest versions are changed for the release, keep the relevant workspace manifests consistent and include that change in the release notes.
- Re-read the release notes for unsupported claims, secrets, customer data, private URLs, or unverified deployment statements.

## Tag and GitHub release

After review and merge on the intended commit:

1. Create the agreed annotated tag, for example `vX.Y.Z`, on that commit.
2. Push the tag only through the authorized maintainer process; this repository does not do that from CI.
3. Create the GitHub release from that tag and use the corresponding changelog section as its notes.
4. Do not create a release, tag, or adoption claim for work that remains unpublished or unverified.

The exact version, tag, and release are decisions for the maintainer; this checklist does not select one.

## Verify deployments separately

`docker-publish.yml` checks that `postgres`, `gateway`, `web`, and `maintenance` are running and probes the internal gateway `/ready` endpoint (`HTTP 200`), while Compose healthchecks retain `/health` for container liveness. Separately verify the public deployment that corresponds to the intended commit:

- Confirm `ADMIN_ORIGIN` and `API_ORIGIN` match the deployed public origin. The Docker deployment serves the admin and the API on one origin and does not use `VITE_API_BASE_URL`.
- Check the public `/health` and `/ready` endpoints, then perform a minimal non-sensitive request through the intended gateway origin.
- Confirm the root-hosted admin loads and can reach the API using the configured origin.
- Confirm the `maintenance` container logged a successful call (`docker compose logs maintenance`) and review logs without exposing secrets.
- Check the deployed `IMAGE_TAG` (`sha-<7 hex>`) matches the intended commit; roll back by re-running the workflow manually with an earlier tag.

Green GitHub checks do not prove that either app deployed successfully or that the self-hosted Firecrawl Local, Firecrawl Cloud, or PostgreSQL container configuration is correct.

## Prisma migrations are separate

A deployment applies pending Prisma migrations: when there are any, `deploy/gateway/deploy.sh` stops the gateway and runs `prisma migrate deploy` before starting the new version (without any, it replaces the gateway while it keeps serving), so merging a migration to `main` is the cutover. Migrations are operationally sensitive and approval-gated, and API startup and builds never apply them. The CI `test:migration` smoke step only validates migrations against disposable `postgres:17-alpine` test schemas and is separate from operational production migrations. Treat the merge, or a manual `bun run db:migrate`, as the approval point:

- Stop any running API process first.
- Take or verify an appropriate PostgreSQL backup (for the bundled container, `docker compose exec -T postgres pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" > backup.sql`) and use a migration-capable direct `DATABASE_URL`; do not use a transaction-only PgBouncer endpoint as-is.
- Review the exact migration and obtain explicit cutover approval before merging it to `main` or running `bun run db:migrate`.
- The post-baseline single-admin cutover intentionally deletes existing users, virtual API keys, and audit-log records, then removes user ownership. This is destructive. It is not applied by API startup, but the deploy workflow stops the gateway and applies every pending migration, so a database that has not yet applied it will be wiped by the next deploy; apply it deliberately or hold deploys until then. Require reviewers on the `production` environment to gate this.
- Verify the API only after the migration completes successfully and the administrator has confirmed the resulting configuration.

For contributor and review expectations, see [`CONTRIBUTING.md`](CONTRIBUTING.md). For security-sensitive release concerns, see [`SECURITY.md`](SECURITY.md).
