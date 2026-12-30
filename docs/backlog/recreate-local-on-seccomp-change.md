# Recreate Local when only the seccomp profile changes

## Problem

Firecrawl Local should be recreated when only `seccomp_profile.json` changes.

## Why deferred

Not recorded.

## What is known

- Compose does not see a change to that file, so `deploy.sh start` keeps the old container.

## Open questions

None recorded.
