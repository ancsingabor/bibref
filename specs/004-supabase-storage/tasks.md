# Tasks: Supabase storage for the hosted server

**Input**: Design documents from `specs/004-supabase-storage/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md),
[data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: Required by the specification. Within each story, write or adapt the tests first
and see them fail for the expected reason.

**Format**: `- [ ] ID [P?] [Story?] Description`. **[P]** means the task touches different
files and depends on no unfinished task in its phase.

**Authorization**: This list does not authorize implementation, pushing, changes to the
shared project or Vercel, or deployment. Tasks marked **Approval** each need a new, specific
yes from the maintainer.

## Phase 1: Setup

- [ ] T001 Run the mandatory SpecGuard prepare step and keep the agreed plan, its evidence and their location outside the repository. Record only a short public summary (agreement date, covered requirements, stopping rule) in `specs/004-supabase-storage/contracts/verification.md`. Do this before any code change.
- [ ] T002 Add `pg` 8.23.1 to `server/package.json` and `server/package-lock.json`. Keep `redis` and `@upstash/redis` until T038.
- [ ] T003 [P] Add the public Supabase root certificate as `server/certs/supabase-root-2021.crt`. Confirm that its SHA-256 fingerprint is `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA` and record source, fingerprint and expiry (2031-04-26) in `server/README.md`.
- [ ] T004 [P] In `.github/workflows/server.yml`, add a PostgreSQL 17 service with a database named `bibref_test_` plus 16 hexadecimal characters, set `TEST_DATABASE_URL`, and run the workflow on pushes to `ci/**`. Make the concurrency group work for pushes. Before the tests, create a setup account limited like Supabase's `postgres` (no superuser, may create roles, owns the test database) and apply the setup with `server/db/local.js` once T010 exists. Keep the Redis service until T039.
- [ ] T005 **Approval.** Ask once for permission to push this branch's work to `ci/004-supabase-storage`, which only runs `.github/workflows/server.yml`. Without it, the checkpoints below cannot be confirmed.

---

## Phase 2: Foundation (blocks all stories)

- [ ] T006 Write guard tests in `server/test/database.test.js`: a remote host, a wrong database name and a database holding another application's schema are refused before anything changes, and the host `postgres` is accepted only for `bibref_local`. No error may contain the address or password.
- [ ] T007 Write connection tests in `server/test/database.test.js` for the settings rules in `contracts/operations.md`: verified encryption with the pinned certificate, TLS options in the address refused, unencrypted access only to `localhost`, `127.0.0.1` or `postgres` and never when `VERCEL` is set, 4 connections per instance, 3 seconds to connect and 5 seconds for an answer.
- [ ] T008 Create the roles, schema `bibref`, tables and constraints from `data-model.md` in `server/db/001-storage.sql`. It runs as one transaction, may be repeated and contains no password. Include the login limits ("at most 10 connections", 4-second statement, 2-second lock, 5-second idle transaction), row security without policies, withdrawn default execute rights, the `setup` version row and the `ready` function. It must work for an account that is not a superuser, including making `bibref_owner` the owner of every object.
- [ ] T009 Create `server/db/001-storage.undo.sql`, which removes only schema `bibref` and its three roles and stops with an error if an outside object depends on them. It must work for the same limited account.
- [ ] T010 Implement the test database guard and `server/db/local.js`, which applies the setup only to databases the guard accepts, using the limited setup account, and sets a throwaway login password there.
- [ ] T011 Implement `server/database.js`: connection pool, encryption rules, time limits, `run(name, args)` limited to the known function names, readiness check (setup version range, clock difference of at most 10 seconds, repeated at most once a minute, failures not remembered) and `close()`. Discard broken connections and never retry.
- [ ] T012 Create `server/test/support/database.js` with fixtures that connect through the restricted login, isolated space and scope per test, and a separate administrator connection for direct inspection and moving timestamps. Close each connection pool when its test ends, and make `npm test` in `server/package.json` run test files one at a time, so that all tests stay within the login's 10 connections.

**Checkpoint**: Setup applies twice and undoes cleanly on a disposable database; T006 and T007 pass.

---

## Phase 3: User Story 1 - Use the research terminal again (P1)

**Goal**: Sessions, commands, history, cancellation and deletion work on PostgreSQL.

**Independent test**: Start a session, run a real lookup, restart the server, reopen the
session, then delete it.

- [ ] T013 [P] [US1] Adapt `server/test/store.test.js` to the new fixtures. Change only what inspected Redis; keep every behavior check. Add exact round-trips for Greek, Hungarian, Hebrew, quotes, `\u0000`, unpaired surrogates and number formatting (FR-005).
- [ ] T014 [P] [US1] Adapt the fixtures and `protectedSnapshot` in `server/test/app.test.js`. Add a check that existing ownership cookies still work and that unknown, foreign and expired sessions give the same answer.
- [ ] T015 [US1] Add `session_create`, `session_get` and `session_remove` to `server/db/001-storage.sql`, following the locking order in `data-model.md`. Opening a session extends its life by seven days and turns an expired reservation into one "interrupted" record.
- [ ] T016 [US1] Add `command_claim`, `command_poll`, `command_cancel` and `command_finish` to `server/db/001-storage.sql` with today's order of checks. Enforce "at most one per session" for leases, "newest 100 records … and at most 2 MiB", and "State plus history must fit in one 2.25 MiB slot". An oversized record loses its output but keeps its outcome.
- [ ] T017 [US1] Rewrite the inside of `server/store.js` on `store.run(name, args)`, keeping method names, arguments, results and `ApiError` codes. Remove `eval`, `lock` and `cancelKey`. Map every database error to `storage_unavailable` without its text, query or address.
- [ ] T018 [US1] Check `server/context-api.js` and `server/app.js` against the new store and change only what is needed. Replace messages that name Redis (FR-007).

**Checkpoint**: `store.test.js` and `app.test.js` pass except for limits completed in Phase 4.
Python suites are expected to fail until Phase 7, because `PythonStore` inherits from `Store`.

---

## Phase 4: User Story 2 - Fair, bounded shared use (P1)

**Goal**: Every limit holds across several server instances.

**Independent test**: Competing requests through two instances never exceed a limit.

- [ ] T019 [P] [US2] Create `server/test/store-race.test.js` with two separate pools of 4 connections and stores and at least 50 simultaneous requests for each case: one request ID sent repeatedly, one session, two global slots, the last daily time, the last capacity slot, and simultaneous accept, finish, cancel and recovery. Fail on any deadlock.
- [ ] T020 [P] [US2] Extend `server/test/store.test.js` with midnight UTC refunds, a late worker after newer work, preview and production sharing one scope with separate sessions, expired rows that are still present but not counted, and refusals that do not extend a rate window.
- [ ] T021 [US2] Add `rate_take`, `usage_read` and `activity_touch` to `server/db/001-storage.sql`. Check every window before counting in any. Activity is "updated at most once a minute per browser; at most 10,000 per scope; counted for 15 minutes".
- [ ] T022 [US2] Complete the shared limits in `command_claim` and `command_finish` in `server/db/001-storage.sql`: "at most two live leases per scope", one hour per UTC day, full reservation before start, and unused time returned once to the lease's day.
- [ ] T023 [US2] Connect `rate`, `usage` and `activity` in `server/store.js`, and adapt `server/test/usage-browser.mjs` to the new fixtures.
- [ ] T024 [US2] Add a `cleanup` function to `server/db/001-storage.sql` and tests for it in `server/test/store.test.js`. It works in small batches, interrupts expired leases first, skips rows in use, and cannot be called by the server login.

**Checkpoint**: Stories 1 and 2 pass, including all race cases.

---

## Phase 5: User Story 3 - Safe behavior during storage problems (P1)

**Goal**: Outages give a clear error, corrupt nothing and never repeat a command.

**Independent test**: Interrupt storage before acceptance, during a run and while saving.

- [ ] T025 [P] [US3] Create `server/test/store-failure.test.js`: refused connection, no answer, connection lost before and after commit for both accepting and saving, wrong setup version, clock difference, exhausted connections and recovery. Count engine starts to prove that nothing runs unconfirmed or twice. Check that errors arrive within 10 seconds and that a secret marker never reaches responses or logs.
- [ ] T026 [US3] Change `server/index.js` so that the server starts without usable storage, serves the page and recovers on a later request. Close the pool on shutdown.
- [ ] T027 [US3] In `server/app.js` and `server/store.js`, apply the total of 9 seconds for storage calls made before an answer or a command start. Stop a running command when polling fails, and report success only after a confirmed save.
- [ ] T028 [US3] Add a browser check to `server/test/usage-browser.mjs`: with storage down, the page loads and explains the problem; after recovery it works without a server restart.

**Checkpoint**: All interruption cases pass (SC-004).

---

## Phase 6: User Story 4 - Keep other applications safe (P1)

**Goal**: The setup cannot expose or affect other applications, or expose bibref's data.

**Independent test**: Apply, repeat and undo the setup beside a stand-in application and try
to cross the boundary both ways.

- [ ] T029 [US4] Create `server/test/database-boundary.mjs`, run separately from `npm test`. It uses its own PostgreSQL server, because roles are shared by all databases on a server and undo must be able to remove them. There, using the limited setup account, it creates a stand-in application with data, rights and a `supabase_migrations` history, the roles `anon`, `authenticated` and `service_role`, and an open `net` schema. It compares all stand-in content before and after apply, repeat and undo.
- [ ] T030 [US4] Extend `server/test/database-boundary.mjs` with refusals: the bibref login reading tables, changing structure, managing roles, calling `cleanup` or reaching the stand-in; browser roles using `bibref`; and an 11th connection. Record the approved `net` exception explicitly and check that no bibref function mentions `net`.
- [ ] T031 [US4] Create `server/db/schedule.sql` and `server/db/schedule.undo.sql` for the single job `bibref-cleanup`, every six hours. Test them in `server/test/database-boundary.mjs` against a stand-in job list holding another application's job, and run the job's command as the limited setup account; the real scheduler is checked at T048.
- [ ] T032 [US4] Fix any finding in `server/db/001-storage.sql` and add the boundary script with its own PostgreSQL 17 service to `.github/workflows/server.yml`.

**Checkpoint**: SC-005 and SC-006 pass on a disposable database.

---

## Phase 7: User Story 5 - Python workspace keeps working where enabled (P2)

**Goal**: Python runs keep their isolation, limits and expiry.

**Independent test**: The existing Python checks pass with the feature enabled.

- [ ] T033 [P] [US5] Adapt `server/test/python-api.test.js` and `server/test/python-local-server.mjs` to the new fixtures, and move the native acceptance container in `.github/workflows/server.yml` to `TEST_DATABASE_URL`. Add two instances starting a run for one session, ending a run while an operation is active, and output totals across several operations.
- [ ] T034 [US5] Add `run_create`, `run_end` and `run_seal` to `server/db/001-storage.sql`. Enforce "At most one unreleased live Python run per parent session", a life of 12 minutes 30 seconds, 256 operations, and the last outcome kept for 60 seconds. Extend `command_finish` so that it adds to `run_bytes` in the same transaction, and closes the run and clears its state after a failed operation.
- [ ] T035 [US5] Rewrite the inside of `server/python-store.js`, keeping its method names, results and error codes.

**Checkpoint**: `npm --prefix server test`, `python-compat.py` and the Python browser checks pass.

---

## Phase 8: User Story 6 - Develop and test without Redis (P2)

**Goal**: One storage system everywhere, usable without any account.

**Independent test**: Start and test the site from a clean checkout using only the
documentation.

- [ ] T036 [US6] Replace Redis in `compose.yaml` with PostgreSQL 17, a persistent volume and a one-time setup step using `server/db/local.js`. The web service uses the restricted login and keeps its current security options.
- [ ] T037 [US6] Add a job to `.github/workflows/server.yml` that starts `compose.yaml` from a clean checkout, saves a session, restarts the services and reopens it.
- [ ] T038 [US6] Remove `redis` and `@upstash/redis` from `server/package.json` and `server/package-lock.json`, and correct the comment in `server/engine.js`. The production dependency audit must stay clean.
- [ ] T039 [US6] Remove the Redis service and settings from `.github/workflows/server.yml`.
- [ ] T040 [P] [US6] Update `server/README.md`, `server/PYTHON.md`, `README.md` and `next-steps.md` with local setup, settings, database setup and undo, outage behavior and steps after a project restore (FR-028). Name no project, organization or other application.
- [ ] T041 [P] [US6] Update the storage statements in `docs/ideas/public-repository-check.md` and `docs/ideas/python-web-mode.md`. Leave `specs/001-*` and `specs/002-*` unchanged.
- [ ] T042 [US6] Run the leftover search in `specs/004-supabase-storage/quickstart.md` and resolve every match. The constitution may mention Redis only as history.

**Checkpoint**: SC-009 and SC-010 pass.

---

## Phase 9: Verification and rollout

- [ ] T043 Extend `server/test/deployment-check.mjs` to open one session 20 times after a warm-up and require at least 19 openings within 2 seconds (SC-007). Make it delete its session even after a failure.
- [ ] T044 Run the full workflow on GitHub Actions for the final commit, review the diff for credentials and private details, and confirm in `specs/004-supabase-storage/quickstart.md` that every scenario has a result.
- [ ] T045 **Approval.** Run the SpecGuard review step: present the exact final checks and their conditions, and get the maintainer's decision on one attempt. Keep the record private and note the decision date in `specs/004-supabase-storage/contracts/verification.md`.
- [ ] T046 Run the approved attempt once with the mandatory SpecGuard verify step and assess it. Stop on every outcome, without repair or repetition. Record only a summary in `specs/004-supabase-storage/contracts/verification.md`.
- [ ] T047 **Approval.** Open the pull request to `feat/server-web-vercel` and, after the maintainer's review, merge it. Confirm that the merged commit contains the security update and no `server/qa/` files (FR-029).
- [ ] T048 **Approval.** The maintainer runs `server/db/001-storage.sql`, sets the login password and runs `server/db/schedule.sql` in Supabase. Compare the other applications' schemas, rights and migration history before and after with read-only checks, as in rollout step 2 of `contracts/operations.md`.
- [ ] T049 **Approval.** The maintainer adds `BIBREF_DATABASE_URL` to Vercel as a secret; the uninstalled Redis resource is disconnected from this project, as in rollout step 3 of `contracts/operations.md`.
- [ ] T050 **Approval.** Deploy a private preview and run `server/test/deployment-check.mjs` and `server/test/browser.mjs`. With read-only checks, confirm the login name, the connection count and that the login's statement, lock and idle limits apply through the pooler. Confirm encryption from the server's side of the connection.
- [ ] T051 **Approval.** Build production without publishing it, run the checks, publish that exact build and run `server/test/deployment-check.mjs` on the public address (SC-001, SC-007).
- [ ] T052 Within 24 hours, confirm a successful cleanup run, then record the rollout results in `specs/004-supabase-storage/quickstart.md` and update `next-steps.md`.

---

## Dependencies

```text
Setup ─> Foundation ─> US1 ─> US2 ─┬─> US3 ─┐
                                   ├─> US4 ─┼─> US6 ─> Verification ─> Rollout
                                   └─> US5 ─┘
```

- US2 needs US1's sessions and commands. US3, US4 and US5 can follow in any order after US2.
- US6 removes Redis, so it waits for US5.
- T015, T016, T021, T022, T024 and T034 change the same SQL file and run one after another.
- T044 to T052 run strictly in order.

## Parallel examples

- **Setup**: T003 and T004.
- **US1**: T013 and T014, before T015.
- **US2**: T019 and T020, before T021.
- **US3**: T025 can be written while US4's T029 is written.
- **US5**: T033 is written before T034.
- **US6**: T040 and T041.

## Strategy

The smallest useful version is Setup, Foundation and US1, tested only on a disposable
database. It must **not** be deployed: US2, US3 and US4 protect the public service and the
other applications, so all P1 stories are needed before going live. Python and Redis removal
complete the slice, and everything ships in one release.

Commit after each phase. Stop and ask the maintainer if a check cannot pass without changing
an agreed limit, permission or behavior.
