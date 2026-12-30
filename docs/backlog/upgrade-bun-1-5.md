# Move to the next Bun 1.5.x release

## Problem

Move from Bun 1.5.0 to the next 1.5.x release.

- Update every pin together: `package.json`, the Bun base image in the `Dockerfile`, and `.github/workflows/deploy.yml`.
- Check whether `fetch` then reports a compressed body that was cut short. If it does, remove `apps/api/src/proxy/upstream-body.ts`.
- Check whether [oven-sh/bun#42200](https://github.com/oven-sh/bun/issues/42200) is fixed.
- Check whether [oven-sh/bun#21614](https://github.com/oven-sh/bun/issues/21614) is fixed, then drop the zod workaround in `apps/api/vitest.config.mjs`.

## Why deferred

Bun 1.5.0 was four days old when it was adopted.

## What is known

- oven-sh/bun#42200 makes each metrics scrape walk the whole heap (13 to 14 ms locally, against 3 to 4 ms on Node.js).

## Open questions

- Which of these does the next release fix?
