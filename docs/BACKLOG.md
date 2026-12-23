# Backlog

Follow-up work that is known but not started. Remove an item when it is done, and record the change in [`CHANGELOG.md`](../CHANGELOG.md). Items deferred by the earlier audit are in [`specs/audit-remediation.md`](specs/audit-remediation.md).

## After the first production deploy on Bun

Commit `c84dbf7` moves the production API from Node.js 22 to Bun 1.5.0. Local checks covered a mock Firecrawl Cloud and 12 minutes of load, so check these on the real deployment:

- [ ] Send one real scrape through Firecrawl Cloud, wait 2 to 4 minutes, then send another. The second one tests reuse of an idle connection, which Bun does not retry for a `POST` if the server has just closed it.
- [ ] Watch gateway memory and `502` responses for the first days. Locally, memory settled near 210 MB at 200 requests per second; a leak slower than 12 minutes can show would not have been seen.

To roll back, see **Rollback** in [`SELF_HOST.md`](../SELF_HOST.md).

## Trial Firecrawl Local in place of the self-hosted stack

`deploy/firecrawl-local/` and the gateway token exist; **Firecrawl Local** in [`SELF_HOST.md`](../SELF_HOST.md) has the runbook.

- [ ] Deploy Local from `docker-publish.yml`; a push does not deploy it today. Publish its image to GHCR, add a deploy step gated on a `FIRECRAWL_LOCAL_ENV_FILE` secret that runs before the gateway step and stops the deploy if Local is not healthy, and handle a rollback to a tag that has no Local image.
- [ ] Run at least 60 minutes of steady load, and compare output on your own URLs (only Firecrawl's pages were compared).
- [ ] Choose `FIRECRAWL_LOCAL_BROWSER`: `auto` is faster but misses content that JavaScript adds.
- [ ] Before real traffic, set `HEALTH_RESTART_AFTER_FAILURES` and a public probe page you control.
- [ ] After switching, stop `deploy/firecrawl` and remove the `FIRECRAWL_ENV_FILE` secret, then decide whether to delete that stack.

## After the first rolling production deploys

- [ ] Watch the first two deploys that run `deploy.sh`. The job log says `deploy: rolling the gateway` or `deploy: stopping first:` with the reason. Production has run a `web` image that can switch gateways since `49b51e7`, so expect a roll unless a migration is pending. A deploy that follows a rollback to an older image stops first.
- [ ] Then add the downtime and migration notes from [`SELF_HOST.md`](../SELF_HOST.md) to the GHCR deployment guide in Notion.

## Upgrade the self-hosted Firecrawl stack

- [ ] Verify the reported advisory CVE-2026-116066 (Playwright DNS rebinding; upstream is said to require v2.11.586 or later), then update `FIRECRAWL_VERSION` and the Playwright service image. The repository pins 2.11.489.

## Move to the next Bun 1.5.x release

Bun 1.5.0 was four days old when it was adopted.

- [ ] Update every pin together: `package.json`, the Bun base image in the `Dockerfile`, and `.github/workflows/deploy.yml`.
- [ ] Check whether `fetch` then reports a compressed body that was cut short. If it does, remove `apps/api/src/proxy/upstream-body.ts`.
- [ ] Check whether [oven-sh/bun#42200](https://github.com/oven-sh/bun/issues/42200) is fixed. It makes each metrics scrape walk the whole heap (13 to 14 ms locally, against 3 to 4 ms on Node.js).
- [ ] Check whether [oven-sh/bun#21614](https://github.com/oven-sh/bun/issues/21614) is fixed, then drop the zod workaround in `apps/api/vitest.config.mjs`.
