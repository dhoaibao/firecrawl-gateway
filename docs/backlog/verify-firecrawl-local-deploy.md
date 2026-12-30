# Verify the first Firecrawl Local deploy

## Problem

The first production deploy of Firecrawl Local needs these checks:

- Check the job: Local rendered a page, the gateway rolled, and a `/v2/scrape` through the public gateway answers with `x-hybrid-firecrawl-backend: self-hosted`.
- Set `HEALTH_PROBE_URL` in `FIRECRAWL_LOCAL_ENV_FILE` to a public page you control.
- Run at least 60 minutes of steady load, and compare output on your own URLs.
- Run `local-refresh` once by hand and read its log; re-enable its schedule if GitHub disables it.

## Why deferred

They can only be done on the real deployment, after the first production deploy of Firecrawl Local.

## What is known

- `docker-publish.yml` deploys Local (see [`SELF_HOST.md`](../../SELF_HOST.md)).

## Open questions

None recorded.
