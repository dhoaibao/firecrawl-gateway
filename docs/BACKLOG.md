# Backlog

Follow-up work that is known but not started. Remove an item when it is done, and record the change in [`CHANGELOG.md`](../CHANGELOG.md). Items deferred by the earlier audit are in [`specs/audit-remediation.md`](specs/audit-remediation.md).

## After the first production deploy on Bun

Commit `c84dbf7` moves the production API from Node.js 22 to Bun 1.5.0. Local checks covered a mock Firecrawl Cloud and 12 minutes of load, so check this on the real deployment:

- [ ] Watch gateway memory and `502` responses for the first days. Locally, memory settled near 210 MB at 200 requests per second; a leak slower than 12 minutes can show would not have been seen.

To roll back, see **Rollback** in [`SELF_HOST.md`](../SELF_HOST.md).

## After the first production deploy of Firecrawl Local

`docker-publish.yml` deploys Local and removes the old stack (see [`SELF_HOST.md`](../SELF_HOST.md)).

- [ ] Check the job: Local rendered a page, the gateway rolled, the old stack is gone, and a `/v2/scrape` through the public gateway answers with `x-hybrid-firecrawl-backend: self-hosted`.
- [ ] Set `HEALTH_PROBE_URL` in `FIRECRAWL_LOCAL_ENV_FILE` to a public page you control.
- [ ] Once sure there is no going back, delete the `FIRECRAWL_ENV_FILE` secret and remove `retire-old` from `deploy/firecrawl-local/deploy.sh`, its test and the workflow.
- [ ] Run at least 60 minutes of steady load, and compare output on your own URLs.
- [ ] Run `local-refresh` once by hand and read its log; re-enable its schedule if GitHub disables it.
- [ ] Recreate Local when only `seccomp_profile.json` changes: Compose does not see it, so `start` keeps the old container.
- [ ] Let `build-local` rebuild only on a real not-found answer: any `imagetools inspect` error now overwrites the content tag.
- [ ] Let the sandbox check of `deploy.sh` also require a Chrome process, as `smoke-test.sh` does.

## After the first rolling production deploy

The first deploy that ran `deploy.sh` (`87535dd`, 2026-12-23) rolled the gateway.

- [ ] Watch the next one too. The job log says `deploy: rolling the gateway` or `deploy: stopping first:` with the reason; expect a roll unless a migration is pending. A deploy that follows a rollback to an image from before `49b51e7` stops first.

## Move to the next Bun 1.5.x release

Bun 1.5.0 was four days old when it was adopted.

- [ ] Update every pin together: `package.json`, the Bun base image in the `Dockerfile`, and `.github/workflows/deploy.yml`.
- [ ] Check whether `fetch` then reports a compressed body that was cut short. If it does, remove `apps/api/src/proxy/upstream-body.ts`.
- [ ] Check whether [oven-sh/bun#42200](https://github.com/oven-sh/bun/issues/42200) is fixed. It makes each metrics scrape walk the whole heap (13 to 14 ms locally, against 3 to 4 ms on Node.js).
- [ ] Check whether [oven-sh/bun#21614](https://github.com/oven-sh/bun/issues/21614) is fixed, then drop the zod workaround in `apps/api/vitest.config.mjs`.
