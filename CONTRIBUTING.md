# Contributing

Thanks for helping improve Firecrawl Gateway. The repository contains two independently deployable apps: a NestJS/Fastify API and a root-hosted React/Vite admin dashboard. Both front Firecrawl (Cloud and the self-hosted Firecrawl Local in `deploy/firecrawl-local`) and PostgreSQL; this repository runs PostgreSQL in the `deploy/gateway` Compose stack but does not run Firecrawl Cloud.

## Project boundaries

- `apps/api` is the gateway API. It proxies `/v1/*` and `/v2/*`, serves health/readiness endpoints, and exposes authenticated administration routes under `/admin/api/*`.
- `apps/admin` is the root-hosted operator dashboard. It talks to the API through `VITE_API_BASE_URL`.
- Firecrawl Cloud is an external deployment prerequisite, not a service maintained by this repository. Self-hosted Firecrawl Local is provided by the Compose stack in `deploy/firecrawl-local`, and the gateway's PostgreSQL by the one in `deploy/gateway`.
- GitHub Actions runs CI (`deploy.yml`) on pull requests and, on pushes to `main`, `docker-publish.yml`, which runs the same checks and then publishes images to GHCR and deploys them over SSH to the `production` environment. A green check is not a deployment confirmation.

## Before you start

- Read the [README](README.md), [Quick Start](QUICKSTART.md), and [Self-Hosting Guide](SELF_HOST.md).
- Follow the admin UI rules in [`docs/DESIGN.md`](docs/DESIGN.md) when changing the dashboard.
- Read [`SECURITY.md`](SECURITY.md) before handling a suspected vulnerability and [`SUPPORT.md`](SUPPORT.md) for non-sensitive questions.
- Read [`RELEASING.md`](RELEASING.md) before preparing a version, tag, or deployment.

## Local development

The only runtime you need is Bun 1.5+.

```bash
bun install
cp .env.example .env
bun run db:generate
bun run dev
```

Keep `.env` and all credentials local. Do not paste API keys, passwords, session values, database URLs, customer data, or private target URLs into issues, pull requests, logs, or committed files.

## Validation

CI runs the following checks on pull requests and on pushes to `main`, and a push to `main` is not built or deployed unless they pass:

```bash
bun run typecheck
bun run lint
bun run format:check
bun run test
bun run build
```

Package scripts and the tests run on Bun, as production does (`bunfig.toml`). Run these checks locally before opening a pull request. For admin-only changes, also run the checks from `apps/admin` as appropriate. Record the exact commands and outcomes in the pull request. CI (`deploy.yml`) also runs the migration smoke test against a disposable PostgreSQL service; it deploys nothing.

## Pull requests and review

- Use the repository pull request template and keep the change focused.
- Explain the problem, the proposed behavior, affected deployment boundary, and any operational or migration risk.
- Add or update tests and documentation when behavior changes.
- Do not commit generated output, local environment files, secrets, customer data, or private target URLs.
- Do not add a dependency without prior discussion and approval.
- Maintainers and the [`CODEOWNERS`](.github/CODEOWNERS) owner review changes for correctness, security, scope, documentation, and verification. Reviewers may request changes, additional evidence, or a narrower scope; no review or response-time SLA is promised.
- A pull request approval does not itself deploy production. Confirm the deployment and external service configuration separately.

## Database and migration warning

Do not run `bun run db:migrate` casually. Stop any running API process first and use a migration-capable direct PostgreSQL connection. The post-baseline single-admin cutover intentionally deletes existing users, virtual API keys, and audit-log records, then removes user ownership. Run migrations only with explicit approval and a verified backup. Prisma migrations are not applied during API startup.

Audit logs are stored only in PostgreSQL; do not add file-based audit persistence. The self-hosted Firecrawl Local (the `deploy/firecrawl-local` stack) is called directly via the `FIRECRAWL_SELF_HOSTED_URL` environment variable rather than an admin setting, while Cloud API keys are encrypted in PostgreSQL.

## Where to ask or report

- Use [`SUPPORT.md`](SUPPORT.md) for non-sensitive setup and usage questions.
- Use [`SECURITY.md`](SECURITY.md) for vulnerabilities; do not open a public issue for them.
- Use the bug and feature issue forms for reproducible problems and proposals.
- Follow [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) for community behavior concerns.
