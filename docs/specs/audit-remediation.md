Status: draft

# Program: audit-remediation

## Goal

Remediate the whole-repository `b-audit` findings across runtime correctness and security, dependency advisories and currentness, verification gaps, and documentation drift in three sequential program runs, leaving unmeasured audit-stats query and daily retention changes deferred until measured.

## Runs

| Order | Slug                            | Scope                                                                                                                                                    | Status                                 |
| ----- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| 1     | `audit-remediation-runtime`     | Runtime privacy, streaming headers, shutdown drain, bounded JSON/error limits, isolated proxy trust                                                      | Done (`c26e651`, `c5dc302`, `cec2ae0`) |
| 2     | `audit-remediation-deps`        | In-range updates (Nest 11.2.12, Fastify 5.12.8, React Router 7.18.7, Vite 8.4.1, Vitest 4.1.12), Zod 3 to 4 upgrade with config tests, `bun audit` rerun | Active                                 |
| 3     | `audit-remediation-verify-docs` | Uncached Redis test config, PostgreSQL migration smoke test, admin smoke test, `/ready` deploy check, `docs/DESIGN.md` updates                           | Planned                                |

## Standing approval

- **Date:** 2026-12-06
- **Commit consent:** `yes` (applies only to each QA-passed run candidate; never authorizes push, PR, amend, or reset)
- **Branch target:** `current` (`main`)
- **Envelope (`program.scope_paths`):** `docs/specs/audit-remediation.md`, `docs/DESIGN.md`, `README.md`, `QUICKSTART.md`, `SELF_HOST.md`, `RELEASING.md`, `.env.example`, `package.json`, `bun.lock`, `turbo.json`, `apps/api/**`, `apps/admin/**`, `deploy/**`, `.github/**`
- **Later-run criteria:** Auto-approved for Runs 2 and 3 when clarified decisions select the single option marked recommended and remain within the envelope.
- **Hard stops:** Dirty or stale baseline; path outside the envelope; missing or non-unique recommendation; later run needing a split; `--program-from` refusal; change to approved acceptance or earlier run behavior; 3 consecutive check, review, or QA failures; `QA BLOCKED`; second counted 45-minute time stop in one run; any push, PR, or live deployment action.
- **Time stop rule:** First 45-minute counted budget hit in each run auto-continues once (`unblock continue`) and is recorded below; a second time stop in the same run stops for user input.

## Decisions

| Run                         | Phase   | Question                                 | Chosen (recommended)                                                                                                                                                                       | Alternatives                                                                                | Basis                                                                              |
| --------------------------- | ------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `audit-remediation-runtime` | clarify | Execution structure?                     | Program mode: 3 sequential runs (runtime, dependencies, verification & docs)                                                                                                               | One full run; security & bugs first                                                         | User selection; `b-flow` step 3/4 size bounds                                      |
| `audit-remediation-runtime` | clarify | Hybrid Cloud-required reserve privacy?   | Keep Cloud-required traffic eligible for Cloud reserve keys; block self-hosted-to-Cloud fallback on sensitive headers or private targets                                                   | Block sensitive reserve keys even on Cloud-required endpoints                               | User selection; `apps/api/src/proxy/policy.ts`, `proxy.service.ts`                 |
| `audit-remediation-runtime` | clarify | Dependency upgrade scope (Run 2)?        | In-range updates plus Zod 3 to 4 upgrade with config tests; keep Nest 12, Prisma 7+, TS 7 out                                                                                              | In-range updates only; include all majors                                                   | User selection; `bun audit` GHSA-mrhx-c7xc-m3w5 & `bun outdated -r`                |
| `audit-remediation-runtime` | clarify | Proxy trust and audit performance scope? | Support IP/CIDR lists in `TRUST_PROXY`, isolate Compose proxy trust, bound JSON traversal and error buffering; defer audit SQL & retention changes until measured                          | Keep `TRUST_PROXY` boolean; raise daily purge cap without measurement                       | User selection; `b-audit` evidence rules, `deploy/gateway/docker-compose.yml`      |
| `audit-remediation-runtime` | clarify | Peer-side IPv6 matching (`R3-1`)?        | Replace `@fastify/proxy-addr` string-list matching with a `node:net.BlockList` predicate via `compileTrustProxy` in `config.ts` and `main.ts`                                              | Keep patching string lists in `config.ts`; narrow scope to disallow dotted-tail IPv6; defer | User selection after Round 3 stop; Node `SocketAddress`/`BlockList` vs `ipaddr.js` |
| `audit-remediation-deps`    | clarify | Dependency update scope?                 | Targeted Bun updates in range across root, API, and admin plus API Zod 3 to 4 (`>=4.6.6`, target `4.6.7`); keep Nest 12, Prisma 7+, TS 7, Vitest 5, lint-staged 17, fastify-raw-body 6 out | In-range only (leaves Zod GHSA open); blanket major upgrade / overrides                     | User selection; `bun outdated -r` & `bun audit`                                    |
| `audit-remediation-deps`    | clarify | Zod 4 compatibility policy?              | Preserve accepted inputs, defaults, fail-closed checks, and app-authored diagnostics without freezing Zod's built-in wording                                                               | Rewrite schemas without preserving diagnostics; defer Zod 4                                 | `apps/api/src/common/config.ts` & `config.test.ts`                                 |

## Run 2 Dependency & Audit Summary (2026-12-06)

- **Frozen lockfile check:** `bun install --frozen-lockfile` passed (`Checked 450 installs across 495 packages`, `bun.lock` SHA-256 unchanged: `bd922c3dd5fa1433fcea1d237a3719c1b65886bd98e3d897b86c1f67a199593b`).
- **Zod resolution (`GHSA-mrhx-c7xc-m3w5`):** Resolved (`zod@4.6.7`, manifest range `^4.6.7` in `apps/api/package.json`). Sole `zod` entry in `bun.lock`, shared cleanly with `eslint-plugin-react-hooks -> zod-validation-error@4.0.2`. Only first-party import: `apps/api/src/common/config.ts`.
- **Nest/Fastify alignment:** `@nestjs/platform-fastify@11.2.12` resolves `fastify@5.12.8`, matching direct `fastify@^5.12.8`; transitive `fast-uri` updated in-range to `4.2.4` and `3.1.9`.
- **Production audit (`bun audit --production`):** `0` vulnerabilities (`checked 185 packages`).
- **Full audit (`bun audit`):** `2` high vulnerabilities remaining (down from `55`):
  - `GHSA-ggr8-5vv4-36mx` (`high`) — `deepmerge-ts@7.1.5` via `workspace:@firecrawl-gateway/api > prisma > @prisma/config > deepmerge-ts` (exact-pinned `"7.1.5"` in `@prisma/config@6.19.3`). Exposure: `prisma` is a devDependency CLI tool invoked operationally by the deployment migration container (`.github/workflows/docker-publish.yml:224-242`, `deploy/gateway/docker-compose.yml:106-116`); `Dockerfile:18,25-29` also copies the full `node_modules` tree into the `api` image, though the long-running server (`dist/main.js`) does not import `prisma` or `@prisma/config` at runtime (reachability during migration was not established). Disposition: **deferred** (requires excluded `prisma` 7+ major upgrade).
  - `GHSA-7589-6fvf-x4pw` (`high`) — `effect@3.21.0` via `workspace:@firecrawl-gateway/api > prisma > @prisma/config > effect` (exact-pinned `"3.21.0"` in `@prisma/config@6.19.3`). Exposure: same `prisma` CLI devDependency path (invoked by the deployment migration container and present in the `api` image via `Dockerfile:18,25-29`, not imported by `dist/main.js`). Disposition: **deferred** (requires excluded `prisma` 7+ major upgrade).
