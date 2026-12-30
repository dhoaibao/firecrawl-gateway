# Rebuild the Local image only when it is missing

## Problem

`build-local` in `docker-publish.yml` should rebuild only on a real not-found answer.

## Why deferred

Not recorded.

## What is known

- Any `imagetools inspect` error now overwrites the content tag.

## Open questions

None recorded.
