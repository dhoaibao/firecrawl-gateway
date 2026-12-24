# Changelog

All notable repository changes are documented here. This file follows the structure of [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Only changes evidenced in the repository are listed; no release or adoption claim is made for the entries below.

## [Unreleased]

### Added

- With the `FIRECRAWL_LOCAL_ENV_FILE` secret set, `docker-publish.yml` publishes a Firecrawl Local image to GHCR, deploys it, requires a real render, points the gateway at it, and only then takes down a self-hosted stack left in `DEPLOY_PATH/firecrawl`. A manual rollback keeps the gateway on Local and leaves Local alone.
- `.github/workflows/local-refresh.yml` rebuilds the Local image weekly and swaps it in when its Debian packages changed and it rendered a page in a trial container; a failure after the swap restores the previous image.
- `deploy/firecrawl-local/`: a one-container Firecrawl Local 0.1.1 stack on trial, with Cloud off, a required token, Chrome's sandbox, a health check that renders a real page, optional restart, and a smoke test. CI validates its Compose file.
- Optional `FIRECRAWL_SELF_HOSTED_TOKEN`: the gateway sends it as a Bearer token to the self-hosted backend only, in place of the client's `Authorization` header. Unset or blank keeps the previous headers; a value shorter than 16 printable ASCII characters or containing whitespace stops startup.
- Contributor, security, conduct, support, issue-reporting, and pull-request guidance.
- A release checklist covering versioning, tags, GitHub releases, deployment verification, and migration boundaries.
- Pull-request CI validates `deploy/gateway` and `deploy/firecrawl` with `docker compose config`.
- Tests for the per-IP limiter through the real application, the proxy path guard, the admin input guards, the authentication guard, and the cron and health controllers.

### Changed

- The admin, the Telegram circuit alert and the docs now call the self-hosted backend Local (Firecrawl Local). API values such as `self-hosted-first`, the `x-hybrid-firecrawl-*` headers, env names, metrics and stored data are unchanged.
- Removed the `retire-old` deploy command and the going-back steps for the old `deploy/firecrawl` stack, so the **Going back** section that an entry below names is gone.
- **Breaking:** `deploy/firecrawl` (the five-service self-hosted Firecrawl stack) is removed, with its `FIRECRAWL_ENV_FILE` deploy step. Firecrawl Local serves only `/v2`, needs a token, and has no `/v2/search`. To go back, revert this change (see **Going back** in `SELF_HOST.md`).
- Firecrawl Local renders every page by default (`FIRECRAWL_LOCAL_BROWSER=always`) and restarts after 3 failed health checks.
- `deploy.sh` refuses a gateway image that cannot send `FIRECRAWL_SELF_HOSTED_TOKEN` while a token is set.
- Leaving Configure or Cloud API Keys with unsaved edits, by a sidebar link, the browser's Back button or Logout, now asks before discarding them; a Cloud key typed but not yet added counts. The admin uses React Router's data router for this.
- The dashboard's Request Volume chart is drawn by time: 24 equal spans from the oldest loaded request to the last update (to the newest match when a custom date leaves today out), with start and end times, instead of groups of four requests in which everything past the newest 180 was dropped.
- The admin dashboard switches pages on the sidebar click: it fetches the other pages' code right after sign-in, and shows a loader at once if a page has not arrived yet, instead of leaving the previous page on screen.
- A deploy without a pending migration no longer stops the gateway: `deploy/gateway/deploy.sh`, run by the deploy workflow, starts the new gateway beside the old one and switches `web` to it once it is ready. A new gateway that does not become ready fails the job and leaves the old one serving. `web` is still replaced, which takes about half a second, or up to 10 seconds while requests are running through it. A pending migration still stops the gateway first. A deploy that has started now finishes on the server if the SSH connection drops, and logs to `last-deploy.log`. `deploy/gateway/test-rollout.sh` tests all of this on a disposable stack, and CI runs shellcheck on both scripts.
- The gateway's PostgreSQL now runs as the `postgres` service of `deploy/gateway/docker-compose.yml` (data in the `postgres_data` volume, not published on the host) instead of an external database. The compose file builds `DATABASE_URL` from `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB`; the deploy verification step also requires `postgres` to be running. Existing deployments must set `POSTGRES_PASSWORD` in the server `.env` and restore their data into the new container before deploying.
- The GHCR deployment workflow also deploys the `deploy/firecrawl` stack when the optional `FIRECRAWL_ENV_FILE` secret is set.
- Added a GHCR deployment flow: a root `Dockerfile` (`api` and `web` targets), `deploy/gateway/` (compose file, nginx config, `.env.example`), and `.github/workflows/docker-publish.yml` that builds, pushes to GHCR, and deploys over SSH, applying pending Prisma migrations, and a `maintenance` service replacing the external cron.
- Removed all Vercel deployment support: both `vercel.json` files, the `api/index.js` serverless entry, the default `handler` export from `apps/api/src/main.ts` (the API now listens only when run directly), and Vercel documentation. The API runs as a long-running server, the admin builds to a static SPA, and the daily `GET /api/cron/maintenance` call is no longer made by the platform (see the GHCR deployment entry above).
- The self-hosted Firecrawl backend is the repository's own `deploy/firecrawl` Docker Compose stack, called directly at `FIRECRAWL_SELF_HOSTED_URL` (default `http://127.0.0.1:3002`) instead of an admin-configured external URL. The `self_hosted_firecrawl_url` setting is removed from the admin UI and settings API.
- Refreshed the canonical agent guidance and Claude redirect.
- Replaced the retired deployment workflow with CI (typecheck, lint, format check, test, build) for pull requests and pushes to `main`.
- Expanded the README with the gateway's architecture, operator use cases, routing behavior, and deployment boundaries.
- `TRUST_PROXY` now accepts `true`/`false` (also `1`/`0`, `yes`/`no`, `on`/`off`) and stops startup for any other value, such as an IP address; previously those values silently left the proxy's address in use as the client address.
- Private-target detection (which keeps a request off Firecrawl Cloud) now also treats single-label hosts such as `http://grafana/`, `100.64.0.0/10` and `::` as private.
- The session cookie's default `Secure` flag reads `NODE_ENV` through the validated configuration instead of directly from the process environment.
- Toolchain: TypeScript `~6.0.2`, ESLint `^10.3.0` and `@types/node` `^22` are aligned across `apps/api` and `apps/admin`; the unused `bcrypt` dependency is removed; the `web` image moves to `nginx/nginx-unprivileged:1.30-alpine`; and the GitHub Actions workflows use `actions/checkout@v7`, `docker/setup-buildx-action@v4`, `docker/login-action@v4`, `docker/metadata-action@v6` and `docker/build-push-action@v7`.
- Bun is pinned to `1.5.0` (from `1.3.14`) in `package.json`, the `Dockerfile` and CI, and the documented minimum is Bun 1.5+. `bun.lock` is unchanged.
- Everything runs on Bun 1.5.0 and Node.js is no longer used: the production API (`oven/bun:1.5.0-slim`, user `bun`), the image build, development, tests and CI. `bunfig.toml` makes package scripts use Bun even where Node.js is installed, `bun run test` runs the API suite on Bun, and the `test:bun` script is gone. The Compose healthcheck, `maintenance` and the `/ready` probe run `bun`, so an image from before `sha-81186f6` cannot be rolled back to; the deploy fails on such a tag before it stops the running stack.
- Formatting uses `bun fmt` and Prettier is removed; `.prettierrc.json` and `.prettierignore` still apply. Type checking in `typecheck` and the admin build uses `bun check`, and the `tsconfig` files drop `baseUrl`, `ignoreDeprecations` and `Node` module resolution. The API build still compiles with `tsc`.
- Linting uses `bun lint` with the rules in the root `bunfig.toml`; ESLint, its plugins and `lint-staged` are removed, and the admin no longer depends on `typescript`. Any warning now fails `bun run lint`, the API and admin gain more rules, and `apps/api/scripts` is linted too. The pre-commit hook runs `bun fmt --staged` and `bun lint --staged`, and refuses a file that needs formatting and is only partly staged.
- `schema.prisma` now matches the applied migrations (`timestamptz` columns and the `idx_*` index names); no migration or database change is involved.
- Documentation states that the deploy workflow applies pending Prisma migrations when it deploys `main`, and corrects the CI, release, quick-start and design-source descriptions to match the repository.

### Fixed

- The dashboard no longer shows zeros and "Monitoring live traffic" when the audit data cannot be loaded: it shows the failure with a Retry button, or keeps the last data and says updates are failing. A background failure is toasted once per outage instead of on every refresh.
- The Virtual API Keys table no longer turns empty when the page size changes or the last key on the last page is revoked.
- The admin no longer lets Save replace stored settings or Cloud API keys after they failed to load: Configure and Cloud API Keys show the failure with a Retry button, and Save is enabled only when something changed. Cloud API Keys also warns when the API returns no key list, which includes keys it cannot decrypt.
- An expired admin session now opens the login page instead of showing empty pages; identical error toasts no longer stack.
- Admin pages no longer scroll sideways on narrow screens; wide tables scroll inside their own area.
- The self-hosted Firecrawl stack pins `playwright-service` to `sha-2728749372ee` instead of `latest`. Builds from before 2026-10-21 have CVE-2026-116066 (a scraped page can reach private addresses through DNS rebinding), and a deploy never refreshed `latest`. If your `.env` or `FIRECRAWL_ENV_FILE` secret sets `PLAYWRIGHT_SERVICE_VERSION`, change it there too.
- A failed upstream call no longer returns the runtime's own error text, which could carry the upstream URL: the `502` body and `x-hybrid-firecrawl-fallback-reason` say `Gateway upstream timeout` or `Gateway upstream request failed`. The audit log adds a short code such as `ECONNREFUSED` or `TIMEOUT`.
- When the upstream disconnected or stalled after its response had started, the client connection stayed open and the upstream URL could be logged. The gateway now closes the connection without ending the response and logs one warning with the backend and short code.
- On Bun, a `gzip`, `deflate`, `br` or `zstd` upstream body that was cut short reached the client as a complete `200` and could be cached. The gateway now decompresses upstream bodies itself there, so such a response is a broken one: the connection is closed, and a truncated error response becomes a `502` without trying another Cloud key. Extra bytes after a `gzip` body are now an error too.
- The per-IP rate limit was never enforced: it ran as Nest middleware, where the Fastify reply it relied on does not exist, so no request was ever answered with `429` and the exempt paths never matched. It is now a Fastify `onRequest` hook, so requests over 300 per minute per IP get `429` with the `X-RateLimit-*` headers, and `/health`, `/ready` and `/admin/api/metrics` are exempt. Deployments behind a reverse proxy must set `TRUST_PROXY=true` or every client shares one limit.
- `/v1/*`, `/v2/*` and the playground forwarded paths containing `..`, `.`, backslashes or encoded dots and separators upstream, which could reach other upstream routes. They are now rejected with `400`.
- Admin endpoints no longer answer `500` for a login request with no body, an API-key create with no body or a name over 255 characters, or a repeated query parameter on the stats and usage endpoints. A stored Firecrawl key list that cannot be decrypted no longer fails `GET /admin/api/settings`; it is omitted with a warning.
- A monthly-quota unit test used a fixed reset date that went stale and now follows the current month.
- A blank `AUTH_ENABLED=` line was read as `false`, which silently switched authentication off. A blank or whitespace-only value now counts as unset, so authentication stays on and startup requires the admin credentials; only an explicit `false`, `0`, `no` or `off` disables it.
- A `url` or `urls` request value without a scheme (for example `10.0.0.5:8080/admin`) was not recognised as a private target, so the request could fall back to Firecrawl Cloud or be cached. Those values are now checked as `http://` URLs; the audit log's target URL is unchanged.
- The cron maintenance bearer token is compared in constant time, matching the metrics and login checks.
- Keys auto-revoked for inactivity by the maintenance run now stop authenticating on that instance immediately instead of after the 30-second validation cache expires.
- Decrypting a stored Firecrawl key setting now requires the full 16-byte AES-GCM authentication tag and rejects a truncated one.
