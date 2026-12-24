# Self-Hosting Guide

This repository deploys a gateway and ships a one-container Firecrawl Local stack (`deploy/firecrawl-local/`) as its self-hosted backend. The gateway's own PostgreSQL runs as the `postgres` service of the gateway stack (`deploy/gateway/`), with its data in the `postgres_data` Docker volume; it is not published on the host.

## Configure

```bash
cp .env.example .env
bun install
bun run db:generate
bun run db:migrate
```

For local development, set a migration-capable direct `DATABASE_URL` to a PostgreSQL you provide; the Docker deployment instead sets `POSTGRES_PASSWORD` (and optionally `POSTGRES_USER`/`POSTGRES_DB`) and the compose file builds `DATABASE_URL` for its containers. Set `SESSION_SECRET`, `FIRECRAWL_KEYS_ENCRYPTION_KEY`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `CRON_SECRET`. Stop any running API process, run `bun run db:migrate`, then start the API; it applies the additive legacy `audit_logs.target_url` compatibility and repair migrations before Prisma reads audit records. The single `ADMIN_EMAIL`/`ADMIN_PASSWORD` pair is the only administrator identity and is not stored in PostgreSQL; changing it changes the credentials accepted after the API restarts. The cutover migration intentionally deletes existing users, virtual API keys, and audit-log records before making keys and audits global. The same URL is used by runtime and migrations; do not use a transaction-only PgBouncer endpoint. The gateway calls the self-hosted backend (see below) directly, at `FIRECRAWL_SELF_HOSTED_URL`; there is no admin setting for it. The default is `http://127.0.0.1:3002`, upstream Firecrawl's port, so set `http://127.0.0.1:3012` for Firecrawl Local.

## Self-hosted backend: Firecrawl Local

`deploy/firecrawl-local/` runs [Firecrawl Local](https://docs.firecrawl.dev/quickstarts/firecrawl-local) 0.1.1 (pre-1.0, AGPL-3.0) as one container. It has no published image, so it is built from crates.io (the Rust build takes about 8 minutes) with Debian's Chromium. To run it by hand:

```bash
cd deploy/firecrawl-local
cp .env.example .env        # set FIRECRAWL_LOCAL_TOKEN (openssl rand -hex 32)
docker compose up -d --build --wait
curl -X POST http://127.0.0.1:3012/v2/scrape -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"url":"https://example.com","formats":["markdown"]}'
./smoke-test.sh             # separate project and port; removes what it starts
```

`$TOKEN` is the value you put in `.env`. Every request needs it, `/health` included. `FIRECRAWL_CLOUD` is fixed to `off`, so nothing is sent to Firecrawl Cloud. Chrome keeps its sandbox: the container drops every capability, and `seccomp_profile.json` is Playwright's profile plus `chroot`, without which Chrome does not start, and minus `io_uring`. Chromium comes from Debian, and an ordinary build reuses the cached layer: by hand, run `docker compose build --pull --no-cache && docker compose up -d --wait` to pick up its security fixes. A server deployed by the workflow gets them weekly (see **Weekly refresh** below).

A gateway run on the same host reaches it with `FIRECRAWL_SELF_HOSTED_URL=http://127.0.0.1:3012` and `FIRECRAWL_SELF_HOSTED_TOKEN` set to that token. The gateway sends `Authorization: Bearer <token>` to the self-hosted backend only, replacing any client value, and never to Firecrawl Cloud. The value must be at least 16 printable ASCII characters without whitespace, otherwise the API does not start; blank sends none. It travels in clear text over `http://`, so keep that traffic on a private network or use TLS. A 401 with `x-hybrid-firecrawl-backend: self-hosted` means the two tokens differ; the gateway does not fall back on it.

**Limits**

- Only the v2 API: `/v1` answers 404. The `markdown`, `html`, `rawHtml`, and `links` formats and JavaScript rendering were tested here; screenshots, PDFs, crawl, map, and batch scrape were not.
- From Local's source, not tested here: `proxy`, `actions`, `mobile`, `location`, `maxAge`, `skipTlsVerification`, and `parsers` are accepted and ignored; `json` and `summary` are skipped with a `warning` while the response still says `success: true`; `PROXY_SERVER` is not read and Chrome connects directly.
- `/v2/search` answers 501. In `self-hosted-first` and `hybrid` with a Cloud key the gateway then uses Cloud, unless sensitive headers or private URLs block fallback; `self-hosted-only` clients get the 501; `cloud-first` asks Cloud first anyway.
- When Chrome fails on a page that did not force rendering, the response can be `success: true` with little or no markdown and a `data.warning`. The gateway does not fall back on that. When rendering was forced (`waitFor`), Local answers 502, and repeated 502s open the gateway's circuit breaker.
- Private addresses: in a test here, Local refused a private target URL and a redirect to one, and a rendered page could not reach one through images, frames, `fetch`, or JavaScript navigation. DNS rebinding and WebSockets were not tested.
- Upstream reports that are still to be ruled out here: the server stops answering under steady load ([#6250](https://github.com/firecrawl/firecrawl/issues/6250)), and rendering fails after the Chrome connection drops ([#6389](https://github.com/firecrawl/firecrawl/issues/6389)). No long load test was run.
- `FIRECRAWL_LOCAL_BROWSER` is `always`: Chrome renders every page. `auto` is faster, but skips pages whose HTML already holds enough text and misses what JavaScript adds to them.
- Memory on a test host: about 10 MiB idle before Chrome starts, about 210 MiB after use, and 311 MiB at peak for 60 small JavaScript pages, six at a time. Real pages need more. The 1536 MB limit is a starting point.

**Health check and restart.** Every 30 seconds the container checks `/health`, and every `HEALTH_PROBE_INTERVAL_SECONDS` (300) it renders `HEALTH_PROBE_URL` and requires markdown without a warning; a failed render is retried on the next run. The default probe page is a third-party scraping sandbox, so set a public one you control: Local refuses a private address, which the check would count as a failure. If the probe page itself cannot be reached, the render is skipped and nothing is counted. After `HEALTH_RESTART_AFTER_FAILURES` (3) failures in a row the container stops and Compose starts it again, which drops crawl and batch jobs still in memory; the reason is logged as `healthcheck: ...; restarting`. `0` only reports an unhealthy container.

**Compared with the Compose stack used before** (20 pages of `firecrawl.dev` and `docs.firecrawl.dev`, one workstation, one run each, `markdown`, `html`, `rawHtml`, `links`):

|                                            | Old stack | Local, `auto` | Local, `always` |
| ------------------------------------------ | --------- | ------------- | --------------- |
| Pages scraped, one at a time / six at once | 13 / 10   | 20 / 20       | 20 / 20         |
| Median time per page, one at a time        | 3.3 s     | 0.6 s         | 5.2 s           |
| Memory, idle                               | 2.3 GiB   | 0.2 GiB       | 0.2 GiB         |
| Memory, peak                               | 2.6 GiB   | 0.5 GiB       | 0.8 GiB         |

The old stack's failures were all `www.firecrawl.dev` pages, where its requests got Vercel's bot check (403). Other sites may behave differently. `always` returned more than 10% extra text on 6 of the 20 pages.

## Deploy with GitHub Container Registry (GHCR)

Pushes to `main` run `.github/workflows/docker-publish.yml`: it builds the `api` and `web` images from the root `Dockerfile`, pushes them to `ghcr.io/<owner>/<repo>-api` and `-web` (tags `sha-<7 hex>` and `latest`), then deploys over SSH using `deploy/gateway/docker-compose.yml`. Images contain no secrets; configuration is written to the server's `.env` at deploy time.

- `gateway`: the NestJS API (server running on Bun, `PORT` 8080, internal only).
- `web`: nginx serving the admin SPA and proxying `/admin/api`, `/v1`, `/v2`, `/health`, and `/ready` to `gateway`. One public origin serves both, so the admin needs no `VITE_API_BASE_URL` and there is no CORS: set `API_ORIGIN` and `ADMIN_ORIGIN` to the same HTTPS origin. In `deploy/gateway/docker-compose.yml`, `web` sits on an isolated `proxy` bridge with pinned IP `${GATEWAY_WEB_IP:-172.30.250.10}`, preserves host nginx's `X-Forwarded-For` verbatim, and `gateway` overrides `TRUST_PROXY` to that pinned IP so peers on the self-hosted backend's network cannot spoof `X-Forwarded-For`. It binds to `127.0.0.1:${WEB_PORT:-8080}` only.
- `maintenance`: calls `GET /api/cron/maintenance` with `CRON_SECRET` at start and every 24 hours, so no host cron is needed. The job permanently deletes audit entries older than 30 days; deletion is batched, so a large backlog drains over several runs. The 30-day window is fixed in code.
- `migrate` (profile `tools`): `prisma migrate deploy`.

**Server setup (once).** Install Docker with the Compose plugin, create a deploy user in the `docker` group with the public half of the deploy SSH key in its `authorized_keys`, and create `DEPLOY_PATH`. Preflight before first deploy: check that `GATEWAY_PROXY_SUBNET` (`172.30.250.0/28` by default) does not overlap any existing host or Docker network (override `GATEWAY_PROXY_SUBNET` and `GATEWAY_WEB_IP` in `.env` if needed; never widen `TRUST_PROXY=true`), and verify that the host nginx block overwrites `X-Forwarded-For` and `X-Forwarded-Proto`. The workflow deploys Firecrawl Local itself (see below), which creates the network `firecrawl-local_default`; the gateway joins it and reaches Local at `FIRECRAWL_SELF_HOSTED_URL=http://firecrawl-local:3002`. For a Cloud-only setup, omit `FIRECRAWL_LOCAL_ENV_FILE` and set `FIRECRAWL_NETWORK` in `ENV_FILE` to an existing network, for example `firecrawl_backend` after `docker network create firecrawl_backend`: the example names the network of Local. Put TLS in front with a host nginx and certbot. Its server block must overwrite the forwarded headers and match the gateway limits, otherwise nginx defaults (1 MiB bodies, 60 s read timeout) reject valid requests:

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

| Secret                     | Value                                                                                                             |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `SSH_HOST`                 | Server hostname or IP                                                                                             |
| `SSH_USER`                 | Deploy user, a member of the `docker` group                                                                       |
| `SSH_PORT`                 | Optional, defaults to 22                                                                                          |
| `SSH_PRIVATE_KEY`          | Private key matching the deploy user's `authorized_keys`                                                          |
| `SSH_KNOWN_HOSTS`          | Output of `ssh-keyscan -p <port> <host>`; verify the fingerprint yourself                                         |
| `DEPLOY_PATH`              | Absolute directory on the server (letters, digits, `. _ / -` only)                                                |
| `ENV_FILE`                 | Full contents of the server `.env`, based on `deploy/gateway/.env.example`                                        |
| `FIRECRAWL_LOCAL_ENV_FILE` | Optional. The `.env` of `deploy/firecrawl-local`; setting it deploys Firecrawl Local and points the gateway at it |

**Firecrawl Local on the server.** `FIRECRAWL_LOCAL_ENV_FILE` needs one line, `FIRECRAWL_LOCAL_TOKEN=<openssl rand -hex 32>` (`start` refuses a shorter token, or one with `$`, `#`, quotes or spaces, before it changes anything). Add `HEALTH_PROBE_URL=` with a public page you control, and any other variable of `deploy/firecrawl-local/.env.example` you want to change; do not set `FIRECRAWL_LOCAL_IMAGE`. On a push with that secret set, the workflow:

1. Builds `<repo>-firecrawl-local:src-<hash>` when `Dockerfile` or `healthcheck.sh` changed. Keep that GHCR package private.
2. Puts `deploy/firecrawl-local` in `$DEPLOY_PATH/firecrawl-local` and runs `deploy.sh start`, which requires a real render inside Chrome's sandbox. If that fails, the job stops and the gateway is not touched.
3. Appends `FIRECRAWL_SELF_HOSTED_URL`, `FIRECRAWL_SELF_HOSTED_TOKEN` and `FIRECRAWL_NETWORK` to the gateway `.env`, on the server, where they win over `ENV_FILE`, then deploys the gateway.
4. Once the gateway reaches Local with its token, takes down a stack left in `$DEPLOY_PATH/firecrawl` (the five-service stack this repository deployed before) and deletes its Compose file and `.env`.

An unchanged image, Compose file and secret leave the Local container running, so a gateway deploy loses no crawl job. A push that changes one of them recreates it, which drops crawl and batch jobs still in memory; there is no automatic restore for that case, so fix it forward. After a token change, Local has the new token before the gateway does, so self-hosted requests get 401 until the gateway has rolled; if the job fails between the two, rerun it. Without the secret, Local is not deployed and the gateway uses `ENV_FILE` as it is.

**Before the first deploy with Local.** Check the route mode on the admin Configure page: the default `cloud-first`, and `hybrid` while it has Cloud-role keys, use the self-hosted backend only when Cloud credit cannot serve a request. Let running crawl and batch jobs finish, because job IDs do not carry over. The server needs memory for both stacks at once, and clients that still call `/v1` get 404. Chrome's sandbox needs unprivileged user namespaces inside Docker; if `start` fails on the server, check `kernel.apparmor_restrict_unprivileged_userns` and the Docker version.

**Weekly refresh.** `.github/workflows/local-refresh.yml` (Sunday 19:17 UTC, or run by hand) rebuilds the image without the apt cache. When the Debian packages changed, `deploy.sh refresh` first runs the new image beside the live one and requires a render, then swaps it in and renders again; if that fails, the previous image is restored and the job fails. A swap drops running crawl and batch jobs, and self-hosted is away while it happens. It refreshes only what apt installs, not Firecrawl Local or the pinned base images. GitHub disables schedules in a public repository after 60 days without activity (re-enable it under Actions), runs them only from the default branch, may delay or drop them under load, and leaves them off in forks. Required reviewers on `production` would hold every run until approved.

**Going back to the old stack.** Revert the commit that introduced Local and push. That needs the `FIRECRAWL_ENV_FILE` secret and the old `FIRECRAWL_SELF_HOSTED_URL` and `FIRECRAWL_NETWORK` in `ENV_FILE`, so keep them until you are sure; the reverted workflow recreates `deploy/firecrawl` on the server. Then stop Local by hand: `cd $DEPLOY_PATH/firecrawl-local && docker compose down && rm verified`.

The workflow appends `IMAGE_PREFIX` and `IMAGE_TAG=sha-<commit>` to `ENV_FILE`, writes it as a `0600` file, logs in to GHCR with the job's short-lived `GITHUB_TOKEN` (no PAT is stored on the server), then runs `docker compose pull` and `deploy.sh`, described below. A final step fails the job unless `postgres`, `gateway`, `web`, and `maintenance` are running. The server `.env` needs `POSTGRES_PASSWORD` (URL-safe, e.g. `openssl rand -hex 24`); the compose file overrides any `DATABASE_URL` in it. Changing `POSTGRES_PASSWORD` later does not change an existing database: alter the role's password inside PostgreSQL first. Keep the major version of `POSTGRES_VERSION` fixed, because the data directory is not compatible across majors. To move off an external database, `pg_dump` it and restore into the `postgres` container before the first deploy. Because migrations run automatically, review the post-baseline single-admin cutover in `RELEASING.md` before the first deploy: it deletes users, virtual API keys, and audit logs on a database that has not applied it yet.

**What a deploy interrupts.** `deploy.sh` first checks that the new image has `bun`, and can send the self-hosted token when one is set, then does one of two things. The job log says which: `deploy: rolling the gateway`, or `deploy: stopping first:` and the reason.

- **Rolling**, when no migration is pending: a second gateway starts next to the running one, `web` switches to it once `/ready` answers, and the old one finishes its requests before it stops. If the new gateway does not become ready, the job fails and the old one keeps serving. The host needs memory for two gateways for that time.
- **Stopping first**, when a **Prisma migration is pending**, its status cannot be read, or the running stack cannot be rolled (no `web`, no healthy gateway, or a `web` image from before `sha-49b51e7`): `maintenance`, `web`, and `gateway` stop, so nothing uses the database, then `prisma migrate deploy` runs (starting `postgres` if needed) and everything starts again. This is a short outage. If the migration fails the services stay stopped: fix forward or redeploy an earlier tag.

Either way `web` is then replaced, because only one container can hold its port. It is away for about half a second, or for up to 10 seconds while requests are still running through it; requests that need longer than that are cut. PostgreSQL is recreated too, with a few seconds without a database, if its settings changed or the pull brought a newer image of the same major version.

A deploy that has started finishes on the server even if the SSH connection drops or the job is cancelled. The job then fails or is cancelled without the result: read `last-deploy.log` in `DEPLOY_PATH`, or rerun the job. The next job waits up to 10 minutes for that deploy to finish before it changes anything. This needs `KillUserProcesses=no` in the server's `logind.conf`, which is the default on Ubuntu; check it on another distribution.

**Rollback.** Run the workflow manually (Actions > docker-publish > Run workflow) with `image_tag` set to an earlier `sha-<7 hex>`. It skips the build and redeploys that image; `latest` is rejected. It does not touch Firecrawl Local, and keeps the gateway on Local once Local has rendered a page on the server, so an image built from a commit before `89c6e68`, which cannot send the token, is refused while the running stack stays up. The same way deploys a gateway fix while the Local step is failing, because the push has already built the image. The oldest image you can roll back to from `main` is `sha-81186f6`: the Compose file and the `/ready` probe run `bun`, which the earlier Node.js images do not have. The job checks for it after pulling, so such a tag fails the run while the current stack stays up. After that, or after a new gateway that did not become ready, the server `.env` still names the failed tag, so rerun the workflow with the running tag before using `docker compose` by hand. To return to a Node.js image, first revert the change that switched these commands to `bun`; to stay on Node.js, also revert `c84dbf7`, or the next push to `main` deploys Bun again. Migrations only move forward. A deploy for a commit that is no longer the head of `main` is skipped as stale.

**Notes.** GHCR packages are private by default; keep them private and do not flip them public. Old and untagged versions are never pruned automatically. If a `GITHUB_TOKEN` pull is denied, fall back to a classic PAT with `read:packages` stored as a secret. GitHub keeps only one pending run per concurrency group, so a delayed older deploy can occasionally replace the newest one in the queue; recover with a manual run using the newest `sha-<7 hex>`. Docker publishes bypass UFW, which is why the compose file binds to `127.0.0.1`.

Run the stack manually with `cd deploy/gateway && cp .env.example .env`, set `IMAGE_PREFIX` and `IMAGE_TAG`, `docker login ghcr.io`, then `docker compose pull && ./deploy.sh`. For local development without Docker, run `bun run build` then `bun run start` in `apps/api` and `bun run dev` in `apps/admin`.

The API remains compatible with `/health`, `/ready`, `/v1/*`, `/v2/*`, and `/admin/api/*`. Request bodies are decoded as UTF-8 before being forwarded: non-UTF-8 payloads such as binary uploads or Latin-1 text are corrupted in transit, so the gateway is intended for UTF-8 JSON traffic. Admin sessions are signed HTTP-only cookies and may need to be re-created at cutover. User-management endpoints and UI have been removed; API keys and audit records are global.

## Routing modes

- `self-hosted-first`: use the self-hosted backend first and fall back to Cloud for eligible requests.
- `self-hosted-only`: never send requests to Cloud.
- `cloud-first`: use Cloud first and fall back to self-hosted when eligible.
- `cloud-only`: use Cloud exclusively.
- `hybrid`: use Cloud-role API keys first, then self-hosted when their credit runs out, then Fallback-role API keys when self-hosted fails. Key roles are set per key in the admin Cloud API Keys page and are ignored by every other mode.

Cloud API keys remain encrypted in PostgreSQL. Sensitive wire or body headers (`authorization`, `cookie`, `x-api-key`, `*token*`, `*secret*`) and private target URLs continue to disable self-hosted-to-Cloud fallback, while Cloud-required requests in `hybrid` mode skip self-hosted and remain eligible for Fallback-role Cloud keys.
