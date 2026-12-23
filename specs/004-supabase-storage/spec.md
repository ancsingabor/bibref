# Feature Specification: Supabase storage for the hosted server

**Feature Branch**: `004-supabase-storage`

**Created**: 2026-12-23

**Status**: Approved by the maintainer on 2026-12-23; implementation not authorized

**Input**: Move all shared storage of the hosted bibref server from Redis to Supabase
PostgreSQL and restore the public site. Preserve current behavior and limits, keep
bibref separate from other applications in the maintainer's shared Supabase project,
and remove Redis from the server, local setup, tests, CI and current documentation.

## Background

The Redis database behind the live site no longer exists. The page loads, but every
request that needs storage fails, so nobody can use the terminal. The maintainer has
decided that Supabase will be the only shared data store (constitution 2.0.0).

This feature changes where data is kept, not what visitors can do. The limits listed
in `server/README.md` and `server/PYTHON.md` on 2026-12-23 are the baseline for
"current behavior" below.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Use the research terminal again (Priority: P1)

As a visitor, I can open the site, start a session, run commands, and come back later
to find my clipboards, settings and history as I left them.

**Why this priority**: The live site is unusable until this works.

**Independent Test**: Start a session, run a real lookup, restart the server, reopen
the session, then delete it.

**Acceptance Scenarios**:

1. **Given** a new visitor, **When** they open the site and run a lookup, **Then** the
   result is shown and saved in their session.
2. **Given** a saved session, **When** the server restarts or another server instance
   answers, **Then** clipboards, settings and history are unchanged.
3. **Given** a running command, **When** the visitor cancels it, **Then** it stops, the
   previous clipboards and settings remain, and the outcome is recorded.
4. **Given** a completed request, **When** the same request arrives again, **Then** the
   recorded outcome is returned and the command does not run again.
5. **Given** a session belonging to one browser, **When** another browser tries to read,
   change, cancel or delete it, **Then** it is refused as if the session did not exist.
6. **Given** a browser that remembers a session from the lost Redis database, **When** the
   visitor returns, **Then** the page opens a new session, as it does today for an expired
   one; choosing the lost session from the recent list says it is unavailable.

---

### User Story 2 - Fair, bounded shared use (Priority: P1)

As the maintainer, I can rely on every existing usage limit, even when many requests
arrive at once or several server instances are running.

**Why this priority**: These limits protect a public service and its running costs. A
site that works without them must not go live.

**Independent Test**: Send competing requests through two server instances that share
one test database, and compare accepted work with each limit.

**Acceptance Scenarios**:

1. **Given** two server instances, **When** many visitors submit commands together,
   **Then** at most two commands run at once and at most one per session.
2. **Given** little daily allowance left, **When** several commands compete for it,
   **Then** accepted reservations never exceed one hour of execution per UTC day.
3. **Given** a command that finishes early, **When** it is recorded, **Then** unused time
   returns to the day on which the command was accepted, even after midnight UTC.
4. **Given** preview and production deployments, **When** both are used, **Then** their
   sessions are separate and the concurrency and daily limits are shared.
5. **Given** a visitor who reaches a rate limit, **When** they are refused, **Then** they
   see which limit applied and when they can retry, and refusals do not extend the wait.
6. **Given** an open usage panel, **When** work starts and finishes, **Then** it shows
   aggregate slots, allowance and approximate active browsers, and no private identifiers.

---

### User Story 3 - Safe behavior during storage problems (Priority: P1)

As a visitor, I get a clear temporary error when storage is unavailable, and I never
lose saved work or have an uncertain command silently run again.

**Why this priority**: The current outage shows that storage can disappear. Failures
must not corrupt sessions or bypass limits.

**Independent Test**: Interrupt the test database before a command is accepted, while it
runs, and while its result is being saved.

**Acceptance Scenarios**:

1. **Given** unavailable storage, **When** a visitor submits a command, **Then** they see
   a temporary-unavailability message and no command runs.
2. **Given** a running command, **When** storage stops responding, **Then** the command is
   stopped, no success is reported, and the last saved state remains.
3. **Given** a server that stops during a command, **When** the reservation expires, **Then**
   the session records an interrupted outcome, becomes usable again, and the command is
   not repeated.
4. **Given** a result whose saving could not be confirmed, **When** the visitor reconnects,
   **Then** they see the recorded outcome or an interruption, and nothing is resubmitted
   for them.
5. **Given** storage that becomes available again, **When** the next request arrives,
   **Then** the service recovers without a manual restart.
6. **Given** storage that is unavailable when the server starts, **When** a visitor opens
   the site, **Then** the page loads and explains the problem.

---

### User Story 4 - Keep other applications safe (Priority: P1)

As the maintainer, I can add bibref to my shared Supabase project without exposing or
affecting my other applications, or exposing bibref's data.

**Why this priority**: The project already holds live data of unrelated applications.

**Independent Test**: In a disposable database containing a stand-in for another
application, apply and undo the bibref setup and try to cross the boundary both ways.

**Acceptance Scenarios**:

1. **Given** bibref's server login, **When** it tries to read or change another
   application's data, **Then** it is refused, except for the exception in FR-020.
2. **Given** the credentials Supabase offers to browsers, **When** they are used to request
   bibref data, **Then** nothing is returned or changed.
3. **Given** another application's data and migration history, **When** bibref's database
   setup is applied, repeated or undone, **Then** both are unchanged.
4. **Given** heavy bibref traffic, **When** its connection allowance is used up, **Then**
   bibref refuses or delays its own requests and does not take more connections.

---

### User Story 5 - Python workspace keeps working where enabled (Priority: P2)

As a visitor of a deployment with Python enabled, I can run scripts exactly as before.

**Why this priority**: Python is disabled in production, but it uses the same storage and
must not break or keep Redis alive.

**Independent Test**: Run the existing Python checks with the feature enabled.

**Acceptance Scenarios**:

1. **Given** a saved terminal session, **When** a Python run starts, **Then** it works on a
   private copy and the terminal session is unchanged.
2. **Given** a Python run, **When** it finishes, is stopped, fails or reaches 12 minutes,
   **Then** its private state is discarded and its slot is released.
3. **Given** a deployment without the feature enabled, **When** a run is requested, **Then**
   it is unavailable, as today.

---

### User Story 6 - Develop and test without Redis (Priority: P2)

As a contributor, I can run and test the server locally and in CI with a disposable
database and no access to the shared project.

**Why this priority**: Leftover Redis setup would keep two storage systems to maintain.

**Independent Test**: From a clean checkout, follow the documentation to start the site and
run the checks.

**Acceptance Scenarios**:

1. **Given** a clean checkout, **When** the documented local start command is used, **Then**
   the full site works with a local database that keeps its data between restarts.
2. **Given** the test suite, **When** it is pointed at a database that is not a recognized
   disposable test database, **Then** it refuses to start.
3. **Given** the finished change, **When** current files are searched, **Then** no Redis
   dependency, setting or instruction remains outside historical records.

### Edge Cases

- Two instances accept, finish, cancel or recover the same command at the same moment.
- A late worker reports a result after its reservation expired and newer work was saved.
- A command crosses midnight UTC, or instances have slightly different clocks.
- A session expires while it is being opened, or while its command is running.
- Capacity is full only because of expired sessions that have not been removed yet.
- History or output reaches its size limit; the outcome must still be recorded.
- Clipboards and output contain Greek, Hungarian, Hebrew or other non-Latin text, quotes
  or characters the database handles specially; they must come back unchanged.
- The site has no visitors for days, so nothing on the server triggers cleanup.
- An old and a new version of the server run together during a deployment.
- The database setup is missing, incomplete or newer than the server expects.
- The shared project is restored from a backup, which returns old sessions and usage.
- Supabase restarts the database for maintenance.

## Requirements *(mandatory)*

### Functional Requirements

**Behavior to preserve**

- **FR-001**: Visitors MUST be able to create, resume, use and delete terminal sessions,
  retrieve recorded outcomes and cancel commands with the same visible results as before.
- **FR-002**: Session reads and changes MUST require the signed browser ownership used
  today. Existing ownership cookies MUST remain valid.
- **FR-003**: A successful command MUST save its state, history entry and revision
  together. A failed, cancelled or interrupted command MUST keep the preceding state and
  still record its outcome.
- **FR-004**: A repeated request MUST return its recorded or running status and MUST NOT
  run again. Reusing a request ID with different content or an outdated revision MUST be
  refused.
- **FR-005**: Saved text MUST be returned exactly as it was stored, in every script the
  server supports.
- **FR-006**: Python runs MUST keep their current ownership, isolation, limits, expiry and
  receipts, and MUST remain disabled by default.
- **FR-007**: Existing addresses, messages and error categories used by the site's own
  pages MUST keep working. Messages naming Redis MUST be replaced.

**Limits**

- **FR-008**: All current limits MUST keep their values and scope:
  two commands at once overall and one per session; one hour of execution per UTC day;
  12 minutes per command; the documented rate limits per browser and per network; 200 MiB
  of session capacity; 100 commands and 2 MiB of history per session; and the documented
  input, clipboard and output sizes.
- **FR-009**: Limits MUST hold when several server instances decide at the same moment.
- **FR-010**: Preview and production MUST have separate sessions and MUST share the
  concurrency, daily execution, network rate and capacity limits, as today.
- **FR-011**: Accepting a command MUST reserve its full time limit first. Unused time MUST
  be returned once; an interrupted command MUST keep its full charge.
- **FR-012**: Usage information MUST stay aggregate and anonymous, count browsers active
  in the last 15 minutes, and be explicit when it is unavailable or out of date.

**Expiry and cleanup**

- **FR-013**: Sessions MUST expire after seven days without use. Expired sessions, runs,
  reservations, rate windows and activity records MUST NOT be readable or counted, even
  before they are physically removed.
- **FR-014**: Expired data MUST be physically removed from the active database within 24
  hours, without manual work and even when the site has no visitors.

**Failure handling**

- **FR-015**: If storage is unavailable or its setup does not match the server, requests
  that need it MUST fail with a temporary error within 10 seconds. The page itself MUST
  still load.
- **FR-016**: No command may start without a confirmed admission record. If confirmation is
  uncertain, the command MUST NOT start and MUST NOT be retried automatically.
- **FR-017**: If storage is lost while a command runs, the server MUST stop the command and
  MUST NOT report success unless the result was confirmed as saved.
- **FR-018**: The service MUST recover by itself when storage returns.

**Separation and privacy**

- **FR-019**: Shared data MUST be kept in the maintainer's existing shared Supabase
  project, only in areas belonging to bibref.
- **FR-020**: The server MUST use its own restricted login. It MUST NOT be able to access
  other applications' data, change the database structure or manage other logins.
  *Exception approved 2026-12-23*: Supabase's own `net` schema, which it opens to every
  login and the maintainer cannot close. The server MUST NOT use it. See [plan.md](plan.md).
- **FR-021**: bibref data MUST NOT be reachable through Supabase's public interfaces or
  with credentials meant for browsers.
- **FR-022**: Applying, repeating or undoing bibref's database setup MUST NOT change or
  block other applications' data or migration history. Undoing removes only bibref's own
  objects.
- **FR-023**: bibref MUST use a fixed maximum number of database connections across all
  its deployments, agreed in the plan with regard to the shared project's limit.
- **FR-024**: Connections MUST be encrypted and verify the server they connect to.
  Database credentials MUST be available only to the server process, never to browsers,
  native subprocesses, logs, images, committed files or command arguments.
- **FR-025**: Logs MUST contain only status, category and duration, including for database
  errors.

**Removal and rollout**

- **FR-026**: Redis MUST be removed from the server, dependencies, local setup, tests, CI
  and current documentation. Specifications 001 and 002 MUST remain unchanged as history.
- **FR-027**: Local and CI checks MUST use a disposable database and MUST refuse to run
  against the shared project.
- **FR-028**: The documentation MUST explain local setup, database setup and undo, required
  settings, expected behavior during an outage, and what to do after a project restore.
- **FR-029**: The deployment MUST include the dependency security update already merged
  into the base branch and MUST NOT include the draft Aquinas Q&A change.
- **FR-030**: Changing the shared project, changing deployment settings, publishing a
  preview and publishing to the public address MUST each happen only after the
  maintainer's explicit approval.

### Key Entities

- **Session**: One visitor's private workspace. Has an owner, engine version, revision,
  clipboards and settings, history, last use and expiry.
- **Command record**: The outcome of one request in a session, used to show history and to
  prevent repeats.
- **Reservation**: Permission for one running command. Holds a slot and daily time until
  the command finishes or the reservation expires.
- **Daily allowance**: Execution time used and reserved for one UTC day, shared by all
  deployments.
- **Rate window**: A temporary count of requests from one browser or network.
- **Activity record**: A short-lived anonymous sign that a browser was active.
- **Python run**: A private, short-lived copy of a session for one script, linked to its
  parent session.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On the public address, a visitor can start a session, complete a real Bible
  lookup, reopen the session with everything intact, and delete it.
- **SC-002**: 100% of existing server, Python and browser checks pass without Redis. A
  check may change only where it inspected Redis itself, and must still cover the same
  behavior.
- **SC-003**: In competing-request tests with two server instances and at least 50
  simultaneous requests, no limit is exceeded and no request runs twice.
- **SC-004**: In every tested interruption, saved sessions keep their last confirmed state,
  no command starts without an admission record, and none is repeated automatically.
- **SC-005**: All attempts to cross between bibref and another application's data, or to
  reach bibref data with browser credentials, are refused, except as noted in FR-020.
- **SC-006**: Applying and then undoing the database setup leaves another application's
  stand-in data and migration history identical.
- **SC-007**: On the deployed site, 95% of session openings complete within 2 seconds when
  the server is already running.
- **SC-008**: Expired test data is never returned or counted, and is gone within 24 hours.
- **SC-009**: A contributor can start the site locally from a clean checkout using only the
  documented steps, without any account or shared credential.
- **SC-010**: A search of current files finds no Redis dependency, setting or instruction.

## Assumptions

- Old sessions are lost. The service starts with empty storage and nothing is migrated.
- Visitors stay anonymous. Supabase user accounts are not introduced.
- "Seven days" follows current behavior: opening a session or submitting a command extends
  its life.
- Supabase's own backups may keep deleted session data for their normal retention period.
  This is accepted for the test site and must be documented.
- A restore of the shared project may bring back old sessions and usage records. Expiry
  rules make outdated ones unusable; no separate financial records exist in this feature.
- There is no working older version to return to, because it needs the missing Redis
  database. If the public release fails its checks, it is not published.
- The connection limit, removal method, database layout and exact login setup are planning
  decisions.
- The existing GitHub Actions workflow runs the database and browser checks. These
  development runs are separate from SpecGuard acceptance evidence.

## Dependencies

- Constitution 2.0.0.
- Access to the maintainer's shared Supabase project and the existing Vercel project, used
  only at the approved rollout steps.
- A finite SpecGuard evidence plan agreed before implementation.

## Out of Scope

- Recovering data from the old Redis database.
- User accounts, sharing sessions between devices, or changed retention.
- Aquinas Q&A code, storage or activation (slices 005, 006 and 008).
- Visual or navigation changes (slices 006 and 007).
- Higher limits, a separate Supabase project or a paid upgrade.
- Changes to the native engine, CLI, Qt or WASM versions.
