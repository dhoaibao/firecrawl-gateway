<!-- b-init-managed:start -->

# Docs index

## What needs no doc

How the system works is in code and tests. Why a line is unusual is in a comment. Why a change was made is in the commit body. Rules, boundaries and checks are in [`AGENTS.md`](../AGENTS.md). Write a doc only for what those cannot hold.

## Doc types

A folder appears with its first doc.

### `decisions/`: `ADR-NNN-<kebab-title>.md`

Only for a choice that is hard to reverse and that a comment or commit body cannot explain. `NNN` has 3 digits and is never reused.

Template: a title that states the decision; Status, Date and Supersedes; Context; Decision; Consequences (what must stay true, when to revisit); Rejected (one line per alternative, with its reason).

Aim for at most about 300 words, more only when a security or data decision needs it. Leave out implementation detail, changed-file lists, test results, how-to steps and open work. A refinement updates the ADR in place. A reversed decision gets a new ADR with `Supersedes: ADR-NNN`, and the old one notes it.

### [`backlog/`](backlog/): `<item>.md`

One file per piece of open or deferred work: Problem, Why deferred, What is known, Open questions. No status and no acceptance criteria: a backlog file is not approved work. Delete it once the work is done or dropped, and record an ADR only when the reason for dropping it matters later.

### `runbooks/`: `<verb>-<object>.md`

Steps a person or agent runs to set up, operate or recover the project: Purpose, Prerequisites, numbered Steps, Verify, Troubleshooting. Commands must be runnable.

## Other docs

- [`specs/`](specs/): approved specs for larger programs of work, with their status and recorded decisions. `audit-remediation.md` also records what that audit deferred.
- [`DESIGN.md`](DESIGN.md): the admin UI design standard, maintained with `b-design`.

## Shared rules

Search for an existing doc and update it in place before creating one. Use lowercase kebab-case ASCII `.md` names with no dates; the exceptions are the `ADR-NNN-` prefix, `README.md` and `DESIGN.md`.

<!-- b-init-managed:end -->
