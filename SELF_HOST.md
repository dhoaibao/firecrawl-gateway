# Self-Hosting Guide

This repository deploys a gateway and ships a Docker Compose stack (`deploy/firecrawl/`) for self-hosting Firecrawl. The gateway's own PostgreSQL runs as the `postgres` service of the gateway stack (`deploy/gateway/`), with its data in the `postgres_data` Docker volume; it is not published on the host.

## Configure

```bash
cp .env.example .env
bun install
bun run db:generate
bun run db:migrate
```

For local development, set a migration-capable direct `DATABASE_URL` to a PostgreSQL you provide; the Docker deployment instead sets `POSTGRES_PASSWORD` (and optionally `POSTGRES_USER`/`POSTGRES_DB`) and the compose file builds `DATABASE_URL` for its containers. Set `SESSION_SECRET`, `FIRECRAWL_KEYS_ENCRYPTION_KEY`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `CRON_SECRET`. Stop any running API process, run `bun run db:migrate`, then start the API; it applies the additive legacy `audit_logs.target_url` compatibility and repair migrations before Prisma reads audit records. The single `ADMIN_EMAIL`/`ADMIN_PASSWORD` pair is the only administrator identity and is not stored in PostgreSQL; changing it changes the credentials accepted after the API restarts. The cutover migration intentionally deletes existing users, virtual API keys, and audit-log records before making keys and audits global. The same URL is used by runtime and migrations; do not use a transaction-only PgBouncer endpoint. The gateway calls the self-hosted Firecrawl from this repository's Docker Compose stack (see below) directly, at `FIRECRAWL_SELF_HOSTED_URL` (default `http://127.0.0.1:3002`); there is no admin setting for it.

## Self-hosted Firecrawl (Docker Compose, 4 GB / single user)

This is the self-hosted backend the gateway routes to: `deploy/firecrawl/docker-compose.yml` runs Firecrawl from the published `ghcr.io/firecrawl/*` images, adapted from the [upstream compose file](https://github.com/firecrawl/firecrawl/blob/main/docker-compose.yaml) and [SELF_HOST.md](https://github.com/firecrawl/firecrawl/blob/main/SELF_HOST.md). It starts `api` (workers included), `playwright-service`, `redis`, `rabbitmq`, and `nuq-postgres`. This database is Firecrawl's own queue store, separate from the gateway's PostgreSQL.

```bash
cd deploy/firecrawl
cp .env.example .env        # set POSTGRES_PASSWORD; keep FIRECRAWL_VERSION pinned
docker compose up -d
curl http://127.0.0.1:3002/v0/health/readiness
curl -X POST http://127.0.0.1:3002/v2/scrape -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com","formats":["markdown"]}'
```

The readiness endpoint is a heartbeat only; the scrape call is the real check. The gateway needs no further configuration when it runs on the same host (the default `FIRECRAWL_SELF_HOSTED_URL=http://127.0.0.1:3002`). If the gateway runs on another host, set `FIRECRAWL_SELF_HOSTED_URL` to an address it can reach, behind an authenticating proxy, VPN, or firewall.

A self-hosted backend or proxy that requires a Bearer token can be given one with `FIRECRAWL_SELF_HOSTED_TOKEN=<token>`; the `deploy/firecrawl` stack does not require one. The gateway sends `Authorization: Bearer <token>` to the self-hosted backend only, replacing any client value, and never to Firecrawl Cloud. The value must be at least 16 printable ASCII characters without whitespace (`openssl rand -hex 32`), otherwise the API does not start; blank sends none. It travels in clear text over `http://`, so keep that traffic on a private network or use TLS. For the Docker deployment, add it to the server `.env` and to the `ENV_FILE` secret, which each deploy writes over `.env`.

- Local run: `.env.example` has commented ~6 GB and ~8 GB presets (concurrency, CPU, and per-service memory ceilings). Replace the active sizing block in `.env` with one of them, then `docker compose up -d`. Leave `FIRECRAWL_BIND_ADDRESS=127.0.0.1` and point a locally run gateway at `http://127.0.0.1:3002`.
- Sizing (default, ~4 GB host): concurrency is cut to `NUQ_WORKER_COUNT=1` (scrape worker processes; upstream default 5) and `PLAYWRIGHT_MAX_CONCURRENT_PAGES=1` (upstream default 10). The harness also starts the API, queue worker, extract worker, prefetch worker, and reconciler as separate Node processes inside the `api` container, so a 2 GB (or smaller) `api` limit is not viable: measured on 2.11.489, memory peaks at 1.8 GiB and settles at about 1.7 GiB with one worker, and peaks at 3.0 GiB and settles near 2.7 GiB with four. Capping the Node heap (`--max-old-space-size` of 128 or 192) made processes crash, so it is not used. Upstream's `NUM_WORKERS_PER_QUEUE`, `MAX_CONCURRENT_JOBS`, and `BROWSER_POOL_SIZE` appear only in its compose and `.env.example`, not in `apps/api/src` (checked at v2.11.473), so they are not used here. Default memory ceilings are api 2.5 GB, playwright 768 MB, rabbitmq 384 MB, postgres 192 MB, redis 64 MB; actual use is about 2.4 GB at idle, so a 4 GB host is workable but tight and 6 GB is more comfortable. Only the `api` figures were measured (one idle-state scrape of `example.com` stayed within them); the other ceilings are estimates, and heavy pages may hit the playwright ceiling and get OOM-killed (containers restart automatically). Scrape one page at a time and tune with `docker stats`. If `curl` returns "Connection reset by peer", check `docker compose logs api` for `Killed` / exit 137 and raise `API_MEM_LIMIT`.
- Security: the API runs with `USE_DB_AUTHENTICATION=false`, so it accepts any request. It is bound to `127.0.0.1` by default; to let the gateway reach it, put an authenticating reverse proxy, VPN, or firewall in front before changing `FIRECRAWL_BIND_ADDRESS`. Postgres, Redis, and RabbitMQ are not published.
- Persistence: like upstream, no volumes are defined, so queued jobs are lost when containers are recreated.
- Versions: `FIRECRAWL_VERSION` pins the API image (the config keys above were checked against source at v2.11.162 and v2.11.473, not 2.11.489); `playwright-service` and `nuq-postgres` publish no version tags, only `sha-<commit>`. `PLAYWRIGHT_SERVICE_VERSION` pins a build from 2026-12-15 that was checked with API 2.11.489 (one page that needs JavaScript, through `/v1` and `/v2`). Do not use a build from before 2026-10-21 (`sha-5e74ff37b41a`): those have CVE-2026-116066, where a scraped page can reach private addresses through DNS rebinding, and raising `FIRECRAWL_VERSION` does not fix it. With `PROXY_SERVER` set, that proxy resolves the addresses, so it must block private ones itself. A value in `.env`, or in the `FIRECRAWL_ENV_FILE` secret, overrides this default, so replace `latest` there. `nuq-postgres` still defaults to `latest`. Upstream warns that compose contract and image release should match, so re-check the upstream compose file when bumping the version.

## Firecrawl Local (one container, on trial)

`deploy/firecrawl-local/` runs [Firecrawl Local](https://docs.firecrawl.dev/quickstarts/firecrawl-local) 0.1.1 (pre-1.0, AGPL-3.0) as one container, as a lighter alternative to the stack above for scrape-heavy use. It has no published image, so Compose builds it from crates.io (the Rust build takes about 8 minutes) with Debian's Chromium. Nothing deploys it for you.

```bash
cd deploy/firecrawl-local
cp .env.example .env        # set FIRECRAWL_LOCAL_TOKEN (openssl rand -hex 32)
docker compose up -d --build --wait
curl -X POST http://127.0.0.1:3012/v2/scrape -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"url":"https://example.com","formats":["markdown"]}'
./smoke-test.sh             # separate project and port; removes what it starts
```

`$TOKEN` is the value you put in `.env`. Every request needs it, `/health` included. `FIRECRAWL_CLOUD` is fixed to `off`, so nothing is sent to Firecrawl Cloud. Chrome keeps its sandbox: the container drops every capability, and `seccomp_profile.json` is Playwright's profile plus `chroot`, without which Chrome does not start, and minus `io_uring`. Chromium comes from Debian, and an ordinary build reuses the cached layer: run `docker compose build --pull --no-cache && docker compose up -d --wait` to pick up its security fixes.

**Limits**

- Only the v2 API: `/v1` answers 404. The `markdown`, `html`, `rawHtml`, and `links` formats and JavaScript rendering were tested here; screenshots, PDFs, crawl, map, and batch scrape were not.
- From Local's source, not tested here: `proxy`, `actions`, `mobile`, `location`, `maxAge`, `skipTlsVerification`, and `parsers` are accepted and ignored; `json` and `summary` are skipped with a `warning` while the response still says `success: true`; `PROXY_SERVER` is not read and Chrome connects directly.
- `/v2/search` answers 501. In `self-hosted-first` and `hybrid` with a Cloud key the gateway then uses Cloud, unless sensitive headers or private URLs block fallback; `self-hosted-only` clients get the 501; `cloud-first` asks Cloud first anyway.
- When Chrome fails on a page that did not force rendering, the response can be `success: true` with little or no markdown and a `data.warning`. The gateway does not fall back on that. When rendering was forced (`waitFor`), Local answers 502, and repeated 502s open the gateway's circuit breaker.
- Private addresses: in a test here, Local refused a private target URL and a redirect to one, and a rendered page could not reach one through images, frames, `fetch`, or JavaScript navigation. DNS rebinding and WebSockets were not tested.
- Upstream reports that are still to be ruled out here: the server stops answering under steady load ([#6250](https://github.com/firecrawl/firecrawl/issues/6250)), and rendering fails after the Chrome connection drops ([#6389](https://github.com/firecrawl/firecrawl/issues/6389)).
- With the default `FIRECRAWL_LOCAL_BROWSER=auto`, a page whose HTML already holds enough text is not rendered, so content that JavaScript adds is missed. Send `waitFor` for such a page, or set `always` to render every page.
- Memory on a test host: about 10 MiB idle before Chrome starts, about 210 MiB after use, and 311 MiB at peak for 60 small JavaScript pages, six at a time. Real pages need more. The 1536 MB limit is a starting point.

**Health check and restart.** Every 30 seconds the container checks `/health`, and every `HEALTH_PROBE_INTERVAL_SECONDS` (300) it renders `HEALTH_PROBE_URL` and requires markdown without a warning; a failed render is retried on the next run. The default probe page is a third-party scraping sandbox, so set a public one you control: Local refuses a private address, which the check would count as a failure. If the probe page itself cannot be reached, the render is skipped and nothing is counted. By default an unhealthy container is only reported (`docker compose ps`). Set `HEALTH_RESTART_AFTER_FAILURES=3`, for example, before it serves real traffic: after that many failures in a row the container stops and Compose starts it again, which drops crawl and batch jobs still in memory. The reason is logged as `healthcheck: ...; restarting`.

**Compare before switching.** Both stacks can run side by side (ports 3002 and 3012), but memory is then the sum of the two: on a 4 GB host the old stack alone is tight, so compare on a larger machine or watch for OOM kills. Send the same real URLs to both and compare success, status, markdown length, link count, and latency, and memory with `docker stats`. Then hold at least 60 minutes of steady load at your real concurrency and count hangs, empty successes, and restarts (`docker inspect -f '{{.RestartCount}}'`). Accept Local only if it has no hangs, empty successes, or OOM kills, no important page is worse, and it uses clearly less memory.

**Switch the gateway.** First check the route mode on the admin Configure page, because it decides how much traffic Local gets. The default `cloud-first`, and `hybrid` while it has Cloud-role keys, use the self-hosted backend only when Cloud credit cannot serve a request. For Local to serve requests first, choose `self-hosted-first` (Cloud as fallback) or `self-hosted-only` (no Cloud). Let running crawl and batch jobs finish before switching: job IDs do not carry over. For the Docker deployment, copy `deploy/firecrawl-local/` to the server and start it there, then change three values in the gateway's `.env`:

| Gateway `.env`                | Firecrawl Local                      | Back to the old stack |
| ----------------------------- | ------------------------------------ | --------------------- |
| `FIRECRAWL_SELF_HOSTED_URL`   | `http://firecrawl-local:3002`        | `http://api:3002`     |
| `FIRECRAWL_NETWORK`           | `firecrawl-local_default`            | `firecrawl_backend`   |
| `FIRECRAWL_SELF_HOSTED_TOKEN` | the value of `FIRECRAWL_LOCAL_TOKEN` | remove                |

Run `docker compose up -d --wait gateway` in the gateway folder; the gateway restarts. Put the same values in the `ENV_FILE` secret, or the next deploy overwrites them. A locally run gateway uses `http://127.0.0.1:3012` and the token.

- To go back after the old stack was stopped or removed, start `deploy/firecrawl` first (and restore `FIRECRAWL_ENV_FILE`), then change the values: the gateway cannot start without the `firecrawl_backend` network.
- A 401 with `x-hybrid-firecrawl-backend: self-hosted` means the two tokens differ; the gateway does not fall back on it.
- Use a hex token: Compose can expand `$` or treat `#` as a comment in `.env` files (not tested).
- Roll these values back before deploying a gateway image older than the token support, or Local refuses every request.
- The memory saving starts once the old stack is stopped. While the `FIRECRAWL_ENV_FILE` secret is set, every deploy starts `deploy/firecrawl` again.

**Comparison on 20 pages of `firecrawl.dev` and `docs.firecrawl.dev`** (one workstation, one run each, `markdown`, `html`, `rawHtml`, `links`):

|                                            | Old stack | Local, `auto` | Local, `always` |
| ------------------------------------------ | --------- | ------------- | --------------- |
| Pages scraped, one at a time / six at once | 13 / 10   | 20 / 20       | 20 / 20         |
| Median time per page, one at a time        | 3.3 s     | 0.6 s         | 5.2 s           |
| Memory, idle                               | 2.3 GiB   | 0.2 GiB       | 0.2 GiB         |
| Memory, peak                               | 2.6 GiB   | 0.5 GiB       | 0.8 GiB         |

The old stack's failures were all `www.firecrawl.dev` pages, where its requests got Vercel's bot check (403). Other sites may behave differently. `always` returned more than 10% extra text on 6 of the 20 pages.

Not tested: your own URLs, the long stability test, and a switch on a server.

## Deploy with GitHub Container Registry (GHCR)

Pushes to `main` run `.github/workflows/docker-publish.yml`: it builds the `api` and `web` images from the root `Dockerfile`, pushes them to `ghcr.io/<owner>/<repo>-api` and `-web` (tags `sha-<7 hex>` and `latest`), then deploys over SSH using `deploy/gateway/docker-compose.yml`. Images contain no secrets; configuration is written to the server's `.env` at deploy time.

- `gateway`: the NestJS API (server running on Bun, `PORT` 8080, internal only).
- `web`: nginx serving the admin SPA and proxying `/admin/api`, `/v1`, `/v2`, `/health`, and `/ready` to `gateway`. One public origin serves both, so the admin needs no `VITE_API_BASE_URL` and there is no CORS: set `API_ORIGIN` and `ADMIN_ORIGIN` to the same HTTPS origin. In `deploy/gateway/docker-compose.yml`, `web` sits on an isolated `proxy` bridge with pinned IP `${GATEWAY_WEB_IP:-172.30.250.10}`, preserves host nginx's `X-Forwarded-For` verbatim, and `gateway` overrides `TRUST_PROXY` to that pinned IP so peers on `firecrawl_backend` cannot spoof `X-Forwarded-For`. It binds to `127.0.0.1:${WEB_PORT:-8080}` only.
- `maintenance`: calls `GET /api/cron/maintenance` with `CRON_SECRET` at start and every 24 hours, so no host cron is needed. The job permanently deletes audit entries older than 30 days; deletion is batched, so a large backlog drains over several runs. The 30-day window is fixed in code.
- `migrate` (profile `tools`): `prisma migrate deploy`.

**Server setup (once).** Install Docker with the Compose plugin, create a deploy user in the `docker` group with the public half of the deploy SSH key in its `authorized_keys`, and create `DEPLOY_PATH`. Preflight before first deploy: check that `GATEWAY_PROXY_SUBNET` (`172.30.250.0/28` by default) does not overlap any existing host or Docker network (override `GATEWAY_PROXY_SUBNET` and `GATEWAY_WEB_IP` in `.env` if needed; never widen `TRUST_PROXY=true`), and verify that the host nginx block overwrites `X-Forwarded-For` and `X-Forwarded-Proto`. The workflow deploys the `deploy/firecrawl` stack itself (see below), which creates the network `firecrawl_backend`; the gateway joins it and reaches Firecrawl at `FIRECRAWL_SELF_HOSTED_URL=http://api:3002`. For a Cloud-only setup, omit `FIRECRAWL_ENV_FILE` and either run `docker network create firecrawl_backend` or set `FIRECRAWL_NETWORK` to another existing network. Put TLS in front with a host nginx and certbot. Its server block must overwrite the forwarded headers and match the gateway limits, otherwise nginx defaults (1 MiB bodies, 60 s read timeout) reject valid requests:

```nginx
server {
    listen 80;
    server_name <DOMAIN>;

    client_max_body_size 5m;        # API_MAX_BODY_BYTES default

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;        # streamed upstream responses
        proxy_read_timeout 130s;    # API_REQUEST_TIMEOUT_MS is 120 s
        proxy_send_timeout 130s;
    }
}
```

**GitHub setup (once).** Create an environment named `production` (Settings > Environments; add required reviewers if each deploy should be approved) and add these secrets to it:

| Secret               | Value                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `SSH_HOST`           | Server hostname or IP                                                                                              |
| `SSH_USER`           | Deploy user, a member of the `docker` group                                                                        |
| `SSH_PORT`           | Optional, defaults to 22                                                                                           |
| `SSH_PRIVATE_KEY`    | Private key matching the deploy user's `authorized_keys`                                                           |
| `SSH_KNOWN_HOSTS`    | Output of `ssh-keyscan -p <port> <host>`; verify the fingerprint yourself                                          |
| `DEPLOY_PATH`        | Absolute directory on the server (letters, digits, `. _ / -` only)                                                 |
| `ENV_FILE`           | Full contents of the server `.env`, based on `deploy/gateway/.env.example`                                         |
| `FIRECRAWL_ENV_FILE` | Optional. Full contents of `deploy/firecrawl/.env`, based on its `.env.example`; enables the Firecrawl deploy step |

When `FIRECRAWL_ENV_FILE` is set, the workflow first uploads `deploy/firecrawl/docker-compose.yml` and that `.env` to `$DEPLOY_PATH/firecrawl` and runs `docker compose up -d --wait` there (no `pull`, so an unchanged file and `.env` is a no-op and queued Firecrawl jobs are not lost on a gateway-only deploy; changing `FIRECRAWL_VERSION` or the compose file recreates the affected services), then checks that `api`, `playwright-service`, `redis`, `rabbitmq`, and `nuq-postgres` are running. The Firecrawl API runs unauthenticated and binds to `127.0.0.1` by default; keep it that way. The workflow appends `IMAGE_PREFIX` and `IMAGE_TAG=sha-<commit>` to `ENV_FILE`, writes it as a `0600` file, logs in to GHCR with the job's short-lived `GITHUB_TOKEN` (no PAT is stored on the server), then runs `docker compose pull` and `deploy.sh`, described below. A final step fails the job unless `postgres`, `gateway`, `web`, and `maintenance` are running. The server `.env` needs `POSTGRES_PASSWORD` (URL-safe, e.g. `openssl rand -hex 24`); the compose file overrides any `DATABASE_URL` in it. Changing `POSTGRES_PASSWORD` later does not change an existing database: alter the role's password inside PostgreSQL first. Keep the major version of `POSTGRES_VERSION` fixed, because the data directory is not compatible across majors. To move off an external database, `pg_dump` it and restore into the `postgres` container before the first deploy. Because migrations run automatically, review the post-baseline single-admin cutover in `RELEASING.md` before the first deploy: it deletes users, virtual API keys, and audit logs on a database that has not applied it yet.

**What a deploy interrupts.** `deploy.sh` first checks that the new image has `bun`, then does one of two things. The job log says which: `deploy: rolling the gateway`, or `deploy: stopping first:` and the reason.

- **Rolling**, when no migration is pending: a second gateway starts next to the running one, `web` switches to it once `/ready` answers, and the old one finishes its requests before it stops. If the new gateway does not become ready, the job fails and the old one keeps serving. The host needs memory for two gateways for that time.
- **Stopping first**, when a **Prisma migration is pending**, its status cannot be read, or the running stack cannot be rolled (no `web`, no healthy gateway, or a `web` image from before `sha-49b51e7`): `maintenance`, `web`, and `gateway` stop, so nothing uses the database, then `prisma migrate deploy` runs (starting `postgres` if needed) and everything starts again. This is a short outage. If the migration fails the services stay stopped: fix forward or redeploy an earlier tag.

Either way `web` is then replaced, because only one container can hold its port. It is away for about half a second, or for up to 10 seconds while requests are still running through it; requests that need longer than that are cut. PostgreSQL is recreated too, with a few seconds without a database, if its settings changed or the pull brought a newer image of the same major version.

A deploy that has started finishes on the server even if the SSH connection drops or the job is cancelled. The job then fails or is cancelled without the result: read `last-deploy.log` in `DEPLOY_PATH`, or rerun the job. The next job waits up to 10 minutes for that deploy to finish before it changes anything. This needs `KillUserProcesses=no` in the server's `logind.conf`, which is the default on Ubuntu; check it on another distribution.

**Rollback.** Run the workflow manually (Actions > docker-publish > Run workflow) with `image_tag` set to an earlier `sha-<7 hex>`. It skips the build and redeploys that image; `latest` is rejected. The oldest image you can roll back to from `main` is `sha-81186f6`: the Compose file and the `/ready` probe run `bun`, which the earlier Node.js images do not have. The job checks for it after pulling, so such a tag fails the run while the current stack stays up. After that, or after a new gateway that did not become ready, the server `.env` still names the failed tag, so rerun the workflow with the running tag before using `docker compose` by hand. To return to a Node.js image, first revert the change that switched these commands to `bun`; to stay on Node.js, also revert `c84dbf7`, or the next push to `main` deploys Bun again. Migrations only move forward. A deploy for a commit that is no longer the head of `main` is skipped as stale.

**Notes.** GHCR packages are private by default; keep them private and do not flip them public. Old and untagged versions are never pruned automatically. If a `GITHUB_TOKEN` pull is denied, fall back to a classic PAT with `read:packages` stored as a secret. GitHub keeps only one pending run per concurrency group, so a delayed older deploy can occasionally replace the newest one in the queue; recover with a manual run using the newest `sha-<7 hex>`. Docker publishes bypass UFW, which is why the compose file binds to `127.0.0.1`.

Run the stack manually with `cd deploy/gateway && cp .env.example .env`, set `IMAGE_PREFIX` and `IMAGE_TAG`, `docker login ghcr.io`, then `docker compose pull && ./deploy.sh`. For local development without Docker, run `bun run build` then `bun run start` in `apps/api` and `bun run dev` in `apps/admin`.

The API remains compatible with `/health`, `/ready`, `/v1/*`, `/v2/*`, and `/admin/api/*`. Request bodies are decoded as UTF-8 before being forwarded: non-UTF-8 payloads such as binary uploads or Latin-1 text are corrupted in transit, so the gateway is intended for UTF-8 JSON traffic. Admin sessions are signed HTTP-only cookies and may need to be re-created at cutover. User-management endpoints and UI have been removed; API keys and audit records are global.

## Routing modes

- `self-hosted-first`: use the self-hosted Firecrawl (the Docker Compose stack in `deploy/firecrawl`) first and fall back to Cloud for eligible requests.
- `self-hosted-only`: never send requests to Cloud.
- `cloud-first`: use Cloud first and fall back to self-hosted when eligible.
- `cloud-only`: use Cloud exclusively.
- `hybrid`: use Cloud-role API keys first, then self-hosted when their credit runs out, then Fallback-role API keys when self-hosted fails. Key roles are set per key in the admin Cloud API Keys page and are ignored by every other mode.

Cloud API keys remain encrypted in PostgreSQL. Sensitive wire or body headers (`authorization`, `cookie`, `x-api-key`, `*token*`, `*secret*`) and private target URLs continue to disable self-hosted-to-Cloud fallback, while Cloud-required requests in `hybrid` mode skip self-hosted and remain eligible for Fallback-role Cloud keys.
