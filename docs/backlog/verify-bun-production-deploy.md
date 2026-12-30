# Verify the Bun production deploy

## Problem

Commit `c84dbf7` moves the production API from Node.js 22 to Bun 1.5.0. Watch gateway memory and `502` responses for the first days.

## Why deferred

It can only be checked on the real deployment, after the first production deploy on Bun.

## What is known

- Local checks covered a mock Firecrawl Cloud and 12 minutes of load.
- Locally, memory settled near 210 MB at 200 requests per second. A leak slower than 12 minutes can show would not have been seen.
- To roll back, see **Rollback** in [`SELF_HOST.md`](../../SELF_HOST.md).

## Open questions

- Does memory stay level on the real deployment?
