# bibref Hosted Server Constitution

## Product Purpose

The hosted product is primarily a source-grounded Aquinas apologetic Q&A in
Hungarian and English. The bibref terminal, Python workspace and book examples are
a secondary research tool and MUST keep working. A failure or exhausted limit in
one part MUST NOT disable the other.

## Core Principles

### I. Preserve existing interfaces and module inputs
Hosted changes MUST preserve standard CLI, Qt, and WASM behavior. Standard CLI
and WASM builds retain `BIBREF_JSON=OFF`; hosted JSON-lines operation is optional.
Module pins, checksums, configs and notices MUST be preserved. Changed native
binaries or module inputs MUST change the engine manifest; incompatible retained
sessions remain readable but cannot execute new commands. Updates taken from upstream
are subject to the same rules.

### II. Enforce ownership and execution isolation
Session IDs alone MUST NOT grant access. Mutations MUST require signed ownership
and same-origin JSON. Native subprocesses MUST receive no database, cookie, provider or
Vercel credentials and retain documented process/memory limits. Browser-worker messages
MUST be treated as untrusted and independently validated by the server.

### III. Preserve state and reconcile uncertain outcomes
Only successful commands MAY commit clipboard/settings changes, guarded by
revision and lease token. Failure, cancellation and interruption MUST preserve the
preceding snapshot. Request receipts and revisions MUST prevent blind replay;
uncertain commands MUST be reconciled rather than automatically resubmitted. Work
MUST NOT start without a recorded admission; an unavailable database MUST deny it.

### IV. Bound shared resources on the server
Concurrency, rate, storage, time and output controls MUST remain server-enforced.
Preview and production share global admission and daily execution allowance.
Usage displays MUST be aggregate, approximate where appropriate, and explicit
about stale/unavailable data.

Supabase PostgreSQL MUST be the only shared data store. Its project also serves
unrelated applications: bibref MUST use only its own schemas and restricted logins,
and MUST NOT read, change or lock other applications' data or migration history.
bibref schemas MUST NOT be exposed through Supabase's public API. Tests MUST use
isolated disposable databases, never the shared project. Destructive actions on
shared data, automatic paid upgrades and team-wide protection changes affecting
unrelated applications are not authorized. Paid provider calls require explicit
approval and MUST stay within server-enforced budgets.

### V. Keep private data and credentials private
Credentials MUST NOT enter public assets, Docker layers, committed files or
command arguments. Browsers MUST NOT receive database or provider credentials.
Platform logs MUST contain status/category/duration rather than commands, verses,
clipboards, Python source/results, or Q&A questions, answers and source excerpts.
Aggregate usage MUST expose no ownership or execution identifiers. Existing private configuration and
evidence MUST be preserved; new SpecGuard evidence belongs outside public checkouts.

## Delivery Constraints

This standalone product targets fork base `feat/server-web-vercel`; it has no
planned upstream merge. `master` MUST remain an unchanged mirror of `kovzol/bibref`.
Upstream updates MUST enter through a reviewed branch and be adapted to this product.
A branch name MUST NOT be treated as deployment evidence.
Deployment requires an explicit request. Python MUST remain disabled by default;
release requires its documented checks and an explicitly authorized enabled preview.
Module notices and source links MUST be retained. Technical hosting does not settle
permission to redistribute or publicly serve copyrighted module content.

Sources: `README.md`, `server/README.md`, `server/PYTHON.md`,
`docker/cli/web/README.md`, and `next-steps.md`. Numeric operational defaults remain
in those documents rather than being restated as immutable constitutional values.

## Verification Workflow

Verification MUST be scoped to the affected hosted or engine path and disclose
omitted coverage. SpecGuard preparation MUST agree a finite acceptance evidence
set and stopping rule before implementation. Plan agreement is separate from
permission to execute checks. Review MUST present concrete checks for an explicit
one-attempt decision. Stop after that final attempt and one bounded artifact
assessment on every outcome; no automatic remediation or retry. Existing evidence
MUST NOT be rewritten as retrospective preparation. Missing/disabled hooks are
integration limitations, not a global enforcement guarantee.

## Governance

This constitution consolidates documented constraints and the requested SpecGuard
workflow; template examples are not adopted principles. Feature plans MUST identify
applicable constraints and disclose unresolved conflicts before implementation.
Constitution amendments MUST receive explicit maintainer approval before adoption.
Normal PR review alone does not authorize an amendment. This policy records the
maintainer decision of 2026-11-01, amended for the direction of 2026-12-23.
The maintainer explicitly approved the 1.0.0 baseline on 2026-11-01
and version 2.0.0 on 2026-12-23. Version changes MUST describe whether they redefine, extend or clarify adopted
constraints: MAJOR redefines or removes a rule, MINOR extends one, and PATCH only
clarifies wording. Plan and pull request reviews MUST check compliance.

Version 2.0.0 redefines the product purpose and shared storage, extends credential,
privacy and paid-call rules, and clarifies upstream updates and admission records.
Current documents describing Redis remain to be updated by the storage migration;
until then this constitution prevails.

**Version**: 2.0.0 | **Ratified**: 2026-11-01 | **Last Amended**: 2026-12-23
