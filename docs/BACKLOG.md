# Backlog

Follow-up work that is known but not started. Remove an item when it is done, and record the change in [`CHANGELOG.md`](../CHANGELOG.md). Items deferred by the earlier audit are in [`specs/audit-remediation.md`](specs/audit-remediation.md).

## After the first production deploy on Bun

Commit `c84dbf7` moves the production API from Node.js 22 to Bun 1.5.0. Local checks covered a mock Firecrawl Cloud and 12 minutes of load, so check these on the real deployment:

- [ ] Send one real scrape through Firecrawl Cloud, wait 2 to 4 minutes, then send another. The second one tests reuse of an idle connection, which Bun does not retry for a `POST` if the server has just closed it.
- [ ] Watch gateway memory and `502` responses for the first days. Locally, memory settled near 210 MB at 200 requests per second; a leak slower than 12 minutes can show would not have been seen.

To roll back, see **Rollback** in [`SELF_HOST.md`](../SELF_HOST.md).

## Remove Node.js completely

Start after production has been stable on Bun for 1 to 2 weeks.

- [ ] Build stage of the root `Dockerfile` (`node:22-bookworm-slim`).
- [ ] `setup-node` and the Node.js test run in `.github/workflows/deploy.yml`.
- [ ] `engines` and the `dev`, `start`, `test` and `test:migration` scripts in `apps/api/package.json`, with `apps/api/scripts/dev.mjs`.
- [ ] Node.js requirements in `QUICKSTART.md`, `CONTRIBUTING.md`, `SUPPORT.md`, `AGENTS.md`, `apps/api/README.md` and the bug report form.
- [ ] The `node` command name in `deploy/gateway/docker-compose.yml` and the `/ready` probe in `docker-publish.yml`. Change it only when rolling back to `sha-d75ee2c` or earlier is no longer needed: those images have no `bun`.

## Move to the next Bun 1.5.x release

Bun 1.5.0 was four days old when it was adopted.

- [ ] Update every pin together: `package.json`, both the build stage and the `api` base image in the `Dockerfile`, and `.github/workflows/deploy.yml`.
- [ ] Check whether [oven-sh/bun#42200](https://github.com/oven-sh/bun/issues/42200) is fixed. It makes each metrics scrape walk the whole heap (13 to 14 ms locally, against 3 to 4 ms on Node.js).
- [ ] Check whether [oven-sh/bun#21614](https://github.com/oven-sh/bun/issues/21614) is fixed, then drop the zod workaround in `apps/api/vitest.config.mjs`.

## Hide runtime error text from clients

When an upstream call fails, `apps/api/src/proxy/proxy.service.ts` returns the runtime's own `error.message` in the `502` body. On Bun that text includes advice meant for developers, and the logged error includes the full upstream URL.

- [ ] Return a fixed message, and keep the target URL out of the logs.

## Handle upstream responses that break midway

These happen on both Node.js and Bun, in `sendProxyResponse` in `apps/api/src/proxy/proxy.service.ts`:

- [ ] If the upstream stalls or disconnects after the response has started, the client connection stays open until the client gives up. Close it instead.
- [ ] If a compressed upstream body is cut short, the client gets `200` with partial data and no sign of an error.

## Correct outdated documentation

- [ ] `AGENTS.md` says `apps/admin` has no `test` script; it has one, and `bun run test` runs it.
- [ ] `CONTRIBUTING.md` says CI runs no database jobs; `deploy.yml` runs the migration smoke test against PostgreSQL.
- [ ] The `CHANGELOG.md` entry for the Bun `1.5.0` pin says it has not run in CI; it has since passed CI and been deployed.
