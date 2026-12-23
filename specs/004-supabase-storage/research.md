# Research: Supabase storage

Date: 2026-12-23. Sources are the current code, Supabase's documentation and read-only
catalog queries on the shared project. No application data was read and nothing changed.

## 1. Facts about the shared project

| Fact | Consequence |
|---|---|
| PostgreSQL 17, Frankfurt, Pro plan | Same region as the server; no pausing for inactivity |
| 60 connections in total; 15 in use when checked | bibref needs a small fixed share |
| Other applications use their own schemas and restricted logins | Follow the same pattern |
| Their migrations share one history | Keep bibref's history separate |
| Scheduled jobs (`pg_cron`) are installed and used | Available for cleanup |
| Every login can use the `net` schema, owned by Supabase | Cannot be withdrawn; see plan exception |

## 2. How the server connects

**Decision**: Shared pooler in transaction mode with `pg`, 4 connections per instance.
A role limit of 10 applies to all bibref deployments together.

**Rationale**: Supabase recommends this mode for environments that start and stop often.
It works over IPv4. Ten connections leave most of the 60 to other applications. When the
limit is reached, bibref gets an error and answers 503; it cannot take more.

**Alternatives considered**: Direct connection (IPv6 only without an add-on). Session mode
(holds a connection per client). Supabase's web API (would expose the schema and needs a
powerful key). Dedicated pooler (IPv6, no benefit at this size).

**Constraint**: No named prepared statements, session settings or session locks.

## 3. Where the rules run

**Decision**: One PL/pgSQL function per store operation. Functions belong to a role that
owns only `bibref` and run with that role's rights. The login can only execute them.

**Rationale**: This matches today's atomic Redis scripts one to one. A single call either
commits or does not, which works with the pooler and keeps locks short. The login cannot
read tables or bypass a limit.

**Alternatives considered**: Transactions in JavaScript (several round trips while holding
locks, and direct table rights). Row-level policies alone (cannot express shared limits).

## 4. Preventing races

**Decision**: Operations that affect shared capacity first lock one row for the limit
scope, then the session row. Session-only operations lock only the session. Rate limits
lock their own rows in a fixed order.

**Rationale**: A fixed order avoids deadlocks. Two commands at a time and at most 88
sessions make one short lock cheap.

**Alternatives considered**: Serializable transactions (need automatic retries, which are
risky for uncertain commands). Advisory locks (invisible to review, easy to collide with
other applications in the same database).

## 5. Time

**Decision**: The server supplies the current time, as today. On connecting, it compares
its clock with the database and treats a difference above 10 seconds as unavailable
storage. Reservations keep the existing 30-second grace period.

**Rationale**: Keeps the existing time-travel tests valid and all comparisons in one call
consistent. The grace period is longer than the allowed difference.

**Alternatives considered**: Database time only. It is stricter, but would need test hooks
or rewriting tests that check behavior rather than Redis.

## 6. Storing text

**Decision**: Keep state and history records as text containing JSON written by the server.
Only fields needed for decisions become columns.

**Rationale**: PostgreSQL's `jsonb` rejects some valid characters, reorders keys and
changes number formatting. Text returns exactly what was saved. Size limits use the byte
length, as today.

## 7. Cleanup without visitors

**Decision**: `pg_cron` runs one bibref job every six hours. It calls a cleanup function
that first records expired reservations as interrupted, then deletes expired rows.

**Rationale**: The server may be stopped for days, so it cannot be responsible. Six hours
leaves room for missed runs within the 24-hour requirement.

**Alternatives considered**: Cleanup during requests (fails without visitors). A Vercel
schedule (wakes the container and needs another protected endpoint).

**Note**: The job list is shared by all applications. bibref adds and removes only its own
entry, by exact name. Local setups skip the job; expired rows are ignored anyway.

## 8. Uncertain outcomes

**Decision**: Never repeat a database call after its result was lost.

- Lost answer while accepting a command: the command does not start. If the reservation was
  saved, it expires and is recorded as interrupted.
- Lost answer while saving a result: the visitor sees a storage error. Reloading shows the
  saved result or, later, an interruption.

**Rationale**: This is the current behavior. The cost is that one session can stay busy, and
its reserved time stay charged, for up to 12 minutes and 30 seconds.

## 9. Setup and undo

**Decision**: Plain SQL files with a setup version in `bibref`. A small local tool applies
them only to local and test databases. The maintainer runs the same files in Supabase's
SQL editor and sets the login password there.

**Rationale**: No agent or script needs the project's administrator password. Each file runs
as one transaction and may be repeated safely.

**Alternatives considered**: `supabase db push` and Supabase's migration tool (both write
to the history shared with other applications).

## 10. Encryption

**Decision**: Always verify certificate and hostname, using Supabase's public root
certificate from the repository. Unencrypted connections are allowed only to a local
database and never on Vercel. TLS options inside the connection address are refused.

**Rationale**: Encryption without verification would not detect an impostor.

## 11. Order of deployment

**Decision**: Database setup first, then a private preview, then an unpublished production
build, then publication. The server accepts a documented range of setup versions.

**Rationale**: Each step can stop without affecting the public address. The version range
lets old and new servers overlap during later deployments.
