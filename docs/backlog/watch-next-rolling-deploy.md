# Watch the next rolling deploy

## Problem

The first production deploy that ran `deploy.sh` rolled the gateway. Watch the next one too.

## Why deferred

It needs another production deploy.

## What is known

- The first one was `87535dd`, on 2026-12-23.
- The job log says `deploy: rolling the gateway` or `deploy: stopping first:` with the reason. Expect a roll unless a migration is pending.
- A deploy that follows a rollback to an image from before `49b51e7` stops first.

## Open questions

None recorded.
