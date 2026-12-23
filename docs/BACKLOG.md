# Backlog

Follow-up work that is known but not started. Remove an item when it is done, and record the change in [`CHANGELOG.md`](../CHANGELOG.md). Items deferred by the earlier audit are in [`specs/audit-remediation.md`](specs/audit-remediation.md).

## After the first production deploy on Bun

Commit `c84dbf7` moves the production API from Node.js 22 to Bun 1.5.0. Local checks covered a mock Firecrawl Cloud and 12 minutes of load, so check these on the real deployment:

- [ ] Send one real scrape through Firecrawl Cloud, wait 2 to 4 minutes, then send another. The second one tests reuse of an idle connection, which Bun does not retry for a `POST` if the server has just closed it.
- [ ] Watch gateway memory and `502` responses for the first days. Locally, memory settled near 210 MB at 200 requests per second; a leak slower than 12 minutes can show would not have been seen.

To roll back, see **Rollback** in [`SELF_HOST.md`](../SELF_HOST.md).

## Trial Firecrawl Local in place of the self-hosted stack

Most requests are scrapes, and the `deploy/firecrawl` stack uses about 2.4 GB at idle. A hand-run spike of `firecrawl-local` 0.1.1 with `FIRECRAWL_CLOUD=off` peaked near 310 MB on 60 small JavaScript pages, six at a time. The gateway can already send it a token (`FIRECRAWL_SELF_HOSTED_TOKEN`).

- [ ] Add `deploy/firecrawl-local/`: a pinned image, a token, Chrome's sandbox on (Playwright's seccomp profile needs `chroot` added), and a health check that scrapes a real JavaScript page and rejects empty or `warning` results. Auto-restart stays off by default.
- [ ] Compare output and memory with the current stack, and run at least 60 minutes of steady load, before switching traffic.
- [ ] Local serves only `/v2`, and `/v2/search` answers `501` with Cloud off; `self-hosted-first` and `hybrid` then fall back to Cloud.

## Upgrade the self-hosted Firecrawl stack

- [ ] Verify the reported advisory CVE-2026-116066 (Playwright DNS rebinding; upstream is said to require v2.11.586 or later), then update `FIRECRAWL_VERSION` and the Playwright service image. The repository pins 2.11.489.

## Move to the next Bun 1.5.x release

Bun 1.5.0 was four days old when it was adopted.

- [ ] Update every pin together: `package.json`, the Bun base image in the `Dockerfile`, and `.github/workflows/deploy.yml`.
- [ ] Check whether `fetch` then reports a compressed body that was cut short. If it does, remove `apps/api/src/proxy/upstream-body.ts`.
- [ ] Check whether [oven-sh/bun#42200](https://github.com/oven-sh/bun/issues/42200) is fixed. It makes each metrics scrape walk the whole heap (13 to 14 ms locally, against 3 to 4 ms on Node.js).
- [ ] Check whether [oven-sh/bun#21614](https://github.com/oven-sh/bun/issues/21614) is fixed, then drop the zod workaround in `apps/api/vitest.config.mjs`.
