Status: draft

# Program: audit-remediation

## Goal

Remediate the whole-repository `b-audit` findings across runtime correctness and security, dependency advisories and currentness, verification gaps, and documentation drift in three sequential program runs, leaving unmeasured audit-stats query and daily retention changes deferred until measured.

## Runs

| Order | Slug                            | Scope                                                                                                                                                    | Status  |
| ----- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| 1     | `audit-remediation-runtime`     | Runtime privacy, streaming headers, shutdown drain, bounded JSON/error limits, isolated proxy trust                                                      | Active  |
| 2     | `audit-remediation-deps`        | In-range updates (Nest 11.2.12, Fastify 5.12.8, React Router 7.18.7, Vite 8.4.1, Vitest 4.1.12), Zod 3 to 4 upgrade with config tests, `bun audit` rerun | Planned |
| 3     | `audit-remediation-verify-docs` | Uncached Redis test config, PostgreSQL migration smoke test, admin smoke test, `/ready` deploy check, `docs/DESIGN.md` updates                           | Planned |

## Standing approval

- **Date:** 2026-12-06
- **Commit consent:** `yes` (applies only to each QA-passed run candidate; never authorizes push, PR, amend, or reset)
- **Branch target:** `current` (`main`)
- **Envelope (`program.scope_paths`):** `docs/specs/audit-remediation.md`, `docs/DESIGN.md`, `README.md`, `QUICKSTART.md`, `SELF_HOST.md`, `RELEASING.md`, `.env.example`, `package.json`, `bun.lock`, `turbo.json`, `apps/api/**`, `apps/admin/**`, `deploy/**`, `.github/**`
- **Later-run criteria:** Auto-approved for Runs 2 and 3 when clarified decisions select the single option marked recommended and remain within the envelope.
- **Hard stops:** Dirty or stale baseline; path outside the envelope; missing or non-unique recommendation; later run needing a split; `--program-from` refusal; change to approved acceptance or earlier run behavior; 3 consecutive check, review, or QA failures; `QA BLOCKED`; second counted 45-minute time stop in one run; any push, PR, or live deployment action.
- **Time stop rule:** First 45-minute counted budget hit in each run auto-continues once (`unblock continue`) and is recorded below; a second time stop in the same run stops for user input.

## Decisions

| Run                         | Phase   | Question                                 | Chosen (recommended)                                                                                                                                              | Alternatives                                                                                | Basis                                                                              |
| --------------------------- | ------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `audit-remediation-runtime` | clarify | Execution structure?                     | Program mode: 3 sequential runs (runtime, dependencies, verification & docs)                                                                                      | One full run; security & bugs first                                                         | User selection; `b-flow` step 3/4 size bounds                                      |
| `audit-remediation-runtime` | clarify | Hybrid Cloud-required reserve privacy?   | Keep Cloud-required traffic eligible for Cloud reserve keys; block self-hosted-to-Cloud fallback on sensitive headers or private targets                          | Block sensitive reserve keys even on Cloud-required endpoints                               | User selection; `apps/api/src/proxy/policy.ts`, `proxy.service.ts`                 |
| `audit-remediation-runtime` | clarify | Dependency upgrade scope (Run 2)?        | In-range updates plus Zod 3 to 4 upgrade with config tests; keep Nest 12, Prisma 7+, TS 7 out                                                                     | In-range updates only; include all majors                                                   | User selection; `bun audit` GHSA-mrhx-c7xc-m3w5 & `bun outdated -r`                |
| `audit-remediation-runtime` | clarify | Proxy trust and audit performance scope? | Support IP/CIDR lists in `TRUST_PROXY`, isolate Compose proxy trust, bound JSON traversal and error buffering; defer audit SQL & retention changes until measured | Keep `TRUST_PROXY` boolean; raise daily purge cap without measurement                       | User selection; `b-audit` evidence rules, `deploy/gateway/docker-compose.yml`      |
| `audit-remediation-runtime` | clarify | Peer-side IPv6 matching (`R3-1`)?        | Replace `@fastify/proxy-addr` string-list matching with a `node:net.BlockList` predicate via `compileTrustProxy` in `config.ts` and `main.ts`                     | Keep patching string lists in `config.ts`; narrow scope to disallow dotted-tail IPv6; defer | User selection after Round 3 stop; Node `SocketAddress`/`BlockList` vs `ipaddr.js` |
