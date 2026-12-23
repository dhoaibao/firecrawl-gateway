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

## Finish the rolling gateway deploy (paused, unreviewed)

`deploy/gateway/deploy.sh` rolls the gateway when no migration is pending and otherwise stops first. **Nothing runs it yet**: `docker-publish.yml` is unchanged, so a push deploys as before. The new `include` in `web.nginx.conf` ships with the next `web` image and does nothing while its file is absent. `deploy/gateway/test-rollout.sh roll|broken|migrate|rollback|recover` tests the script on a disposable stack (port 18080, takes several minutes).

Tested: five rolls in a row lost no request while the gateway was replaced, then `web` was away for about 10.3 s each time. The likely cause is that `maintenance` ignores SIGTERM and Compose waits its 10 s before starting the new `web`.

- [ ] Run all five scenarios. The `maintenance` stop added for the 10 s gap was never tested, and `broken`, `migrate`, `rollback` and `recover` have only run against the old stop-first commands.
- [ ] In `docker-publish.yml`, upload `deploy.sh` beside the compose file and run it over `ssh -n` after `compose pull`, in place of the stop, migrate and up commands. The first deploy still stops first.
- [ ] Document it in `SELF_HOST.md`, `RELEASING.md`, `README.md`, `SECURITY.md`, `AGENTS.md`, and `CHANGELOG.md`: when a deploy rolls, the `web` gap (up to 10 s while long requests are in flight), and that migrations still stop the gateway.
- [ ] Get an independent review before the workflow uses the script, then watch the first two real deploys.
- [ ] Afterwards, add the downtime and migration notes to the GHCR deployment guide in Notion.

## Upgrade the self-hosted Firecrawl stack

- [ ] Verify the reported advisory CVE-2026-116066 (Playwright DNS rebinding; upstream is said to require v2.11.586 or later), then update `FIRECRAWL_VERSION` and the Playwright service image. The repository pins 2.11.489.

## Move to the next Bun 1.5.x release

Bun 1.5.0 was four days old when it was adopted.

- [ ] Update every pin together: `package.json`, the Bun base image in the `Dockerfile`, and `.github/workflows/deploy.yml`.
- [ ] Check whether `fetch` then reports a compressed body that was cut short. If it does, remove `apps/api/src/proxy/upstream-body.ts`.
- [ ] Check whether [oven-sh/bun#42200](https://github.com/oven-sh/bun/issues/42200) is fixed. It makes each metrics scrape walk the whole heap (13 to 14 ms locally, against 3 to 4 ms on Node.js).
- [ ] Check whether [oven-sh/bun#21614](https://github.com/oven-sh/bun/issues/21614) is fixed, then drop the zod workaround in `apps/api/vitest.config.mjs`.
