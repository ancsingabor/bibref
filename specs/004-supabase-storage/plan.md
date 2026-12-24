# Implementation Plan: Supabase storage for the hosted server

**Branch**: `004-supabase-storage` | **Date**: 2026-12-23 | **Spec**: [spec.md](spec.md)

**Input**: `specs/004-supabase-storage/spec.md`

## Summary

Replace the Redis store with PostgreSQL behind the same `Store` and `PythonStore`
methods, so routes and pages barely change. Each store method calls one database
function that does its work in one short transaction. The server logs in with a
restricted role that may only call those functions, in a schema named `bibref`.

Sessions, history, reservations and limits become normal tables. One locked row per
limit scope makes admission decisions one at a time across all server instances.
Expired data is ignored by every query and removed by a scheduled job every six hours.

Local setup and CI use a disposable PostgreSQL 17. The maintainer runs the setup in the
shared project, using files tested in CI. Nothing in this plan authorizes that step, a
deployment or implementation.

## Technical Context

**Language/Version**: JavaScript ES modules on Node 24; PL/pgSQL on PostgreSQL 17

**Primary Dependencies**: Add `pg` 8.23.1, the version already used by draft PR #10.
Remove `redis` and `@upstash/redis`. No ORM, migration framework or Supabase client.

**Storage**: Shared Supabase project (PostgreSQL 17, Frankfurt), schema `bibref`, through
the shared connection pooler in transaction mode. See [data-model.md](data-model.md).

**Testing**: `node:test`, existing Playwright scripts, and one separate database-boundary
script, all against disposable PostgreSQL 17 on GitHub Actions

**Target Platform**: Existing Linux container on Vercel, `fra1`

**Project Type**: Web service with a static browser client

**Performance Goals**: 95% of session openings within 2 seconds on a running server

**Constraints**: At most 10 database connections for all deployments together and 4 per
server instance; storage failures reported within 10 seconds; no session-level database
features, because the pooler does not support them; no credentials in arguments or files

**Scale/Scope**: At most 88 live sessions (200 MiB in 2.25 MiB slots), two running
commands, about 300 lines of store code replaced, 18 current files that mention Redis

## Constitution Check

*Checked against version 2.0.0 before research and again after design.*

| Rule | Result | How the design complies |
|---|---|---|
| Product purpose | Pass | Restores the secondary research tool; Q&A is untouched |
| I. Interfaces and modules | Pass | No engine, CLI, Qt, WASM or module change |
| II. Ownership and isolation | Pass | Ownership checked inside each function; the native process environment stays an allow-list |
| III. State and uncertainty | Pass | State, history and revision change in one transaction; no automatic retry |
| IV. Bounded resources | Pass | Limits decided under one database lock; fixed connection limit |
| IV. Only bibref's own data | **Approved exception** | See Complexity Tracking |
| IV. Disposable test databases | Pass | Tests accept only a local database with a test name |
| V. Credentials and logs | Pass | One server-only setting; errors reduced to categories |
| Delivery and verification | Pass | Rollout steps need separate approval; SpecGuard preparation precedes implementation |

**Implementation gate: pending.** The maintainer approved this plan and the exception on
2026-12-23. The task list and an agreed SpecGuard evidence plan are still needed.

## Design decisions

Reasons and alternatives are in [research.md](research.md).

1. **Same methods, new inside.** `Store` keeps its method names, results and error codes.
   `store.run` stays the single place where storage is called, which tests replace to
   simulate failures.
2. **One function per operation.** No operation spans several requests to the database, so
   a lost connection cannot leave a half-finished change.
3. **History as rows.** A command adds one row instead of rewriting up to 2 MiB. Trimming
   happens in the same transaction.
4. **Exact text.** Saved state and records are stored as text and never reinterpreted by
   the database, so every character returns unchanged.
5. **Reservations as rows.** One row holds the running command, its time reservation and
   its cancellation flag. An expired row becomes an "interrupted" record.
6. **Fail closed.** A missing setting, unreachable database or wrong setup version gives
   the existing 503 response. The server still starts, serves the page and recovers.
7. **Own setup history.** Setup versions live in `bibref`, not in the migration history
   shared with other applications.
8. **Verified encryption.** Supabase's public root certificate is included in the image.
   Checked on 2026-12-23: Supabase's Frankfurt pooler passes certificate and hostname
   verification with it. It expires on 2031-04-26.

## Project Structure

### Documentation (this feature)

```text
specs/004-supabase-storage/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── storage.md       # Database functions and permissions
│   ├── operations.md    # Settings, setup, rollout and undo
│   └── verification.md  # Agreed evidence, in short
└── checklists/requirements.md
```

### Source Code (repository root)

```text
server/
├── store.js                     # Rewritten inside; same methods
├── python-store.js              # Rewritten inside; same methods
├── database.js                  # New: connection, encryption, timeouts, readiness
├── index.js                     # Start even when storage is unavailable
├── app.js                       # Only where messages or outage handling need it
├── certs/supabase-root-2021.crt # New: public certificate
├── db/
│   ├── 001-storage.sql          # New: roles, schema, tables, functions, permissions
│   ├── 001-storage.undo.sql     # New: removes only bibref objects
│   ├── schedule.sql             # New: cleanup job, Supabase only
│   ├── schedule.undo.sql
│   └── local.js                 # New: applies setup to local and test databases only
└── test/
    ├── support/database.js      # New: test database guard, fixtures, direct inspection
    ├── store.test.js            # Existing behavior, new inspection helpers
    ├── store-race.test.js       # New: two instances, 50 simultaneous requests
    ├── store-failure.test.js    # New: interruption, uncertain outcomes, recovery
    ├── database-boundary.mjs    # New: permissions, repeat and undo; run separately
    └── ...                      # App, Python and browser suites: fixture changes only

compose.yaml, .github/workflows/server.yml, README.md, next-steps.md,
server/README.md, server/PYTHON.md, server/engine.js (comment), docs/ideas/*.md
```

**Structure Decision**: Extend the existing `server/` application. SQL lives in
`server/db/` so it is reviewed, tested and versioned with the code that calls it.

## Implementation order

1. **Foundation**: test database guard, CI database, connection module, setup and undo
   files.
2. **Terminal sessions** (Stories 1 and 2): sessions, history, reservations, limits, usage;
   then the two-instance race tests.
3. **Failures** (Story 3): startup without storage, uncertain outcomes, recovery.
4. **Separation** (Story 4): boundary checks and the cleanup job.
5. **Python runs** (Story 5): linked private sessions.
6. **Remove Redis** (Story 6): dependencies, local setup, CI and documentation.
7. **Rollout** (SC-001, SC-007): the approval steps in
   [contracts/operations.md](contracts/operations.md).

Redis stays in the branch until step 6, but nothing is deployed before all steps pass.

## Requirement coverage

| Requirements | Evidence |
|---|---|
| FR-001–005 | `store.test.js`, `app.test.js`, terminal browser checks, text round-trip cases |
| FR-006 | `python-api.test.js`, Python browser checks |
| FR-007 | Existing app and browser checks; message search |
| FR-008–012 | `store.test.js`, `store-race.test.js`, usage browser check |
| FR-013–014 | Expiry cases with moved timestamps; cleanup function test; job run record at rollout |
| FR-015–018 | `store-failure.test.js`, startup with no database, `cancel-browser.mjs` |
| FR-019–023 | `database-boundary.mjs`; repeated read-only checks at rollout |
| FR-024–025 | Connection option tests, log sentinel tests, image and diff review |
| FR-026–028 | Whole-word search, clean-checkout local start on GitHub Actions, documentation review |
| FR-029–030 | Commit comparison and recorded approvals before each rollout step |

## Known limits of the evidence

- CI uses standard PostgreSQL. Supabase's pooler, scheduled jobs and role limit can only be
  confirmed in the shared project, so they are explicit rollout checks.
- CI runs the setup with an account limited like Supabase's `postgres`, not as a superuser.
  Remaining differences would show in rollout step 2, before anything is deployed.
- The existing test that moves the clock past midnight keeps working because the server
  supplies the time. Real clock differences between instances are limited by a check at
  connection time, not eliminated.
- PR #10 changes some of the same files. After this slice merges, that branch must take in
  the new base before slice 005 continues.

## Complexity Tracking

| Exception | Why needed | Alternatives |
|---|---|---|
| bibref's login can technically reach Supabase's `net` schema, which holds outgoing web requests queued by the database and their responses for about 6 hours. FR-020 and Principle IV say it must not reach other applications' data. | Supabase grants this to every database login. The schema belongs to Supabase's own administrator, so the maintainer's account cannot withdraw it. Existing application logins in this project have the same access. | A separate project removes the exposure but costs about $10 a month and changes the maintainer's decision. Removing the extension could break other applications. |

**Approved by the maintainer on 2026-12-23**: accept this one exception. The server sends only
fixed calls to `bibref` functions, and those functions run as an owner with no use of
`net`. Boundary checks prove that everything else is refused. Revisit it if another
application starts sending secrets through `net`, or if Supabase changes the default.
