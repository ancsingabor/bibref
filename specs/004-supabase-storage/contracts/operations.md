# Contract: Settings, setup and rollout

## Settings

| Setting | Where | Meaning |
|---|---|---|
| `BIBREF_DATABASE_URL` | Server only | Login address for `bibref_server_login` |
| `BIBREF_NAMESPACE` | Server, optional | Session space, as today |
| `TEST_DATABASE_URL` | Tests only | Disposable database |
| `BOUNDARY_DATABASE_URL` | Boundary check only | Disposable database on its own server |
| `LOCAL_DATABASE_URL` | Local setup only | Database `bibref_local` |

- On Vercel, `BIBREF_DATABASE_URL` is a secret for preview and production. The connection
  always verifies the certificate and hostname.
- Without encryption, only `localhost`, `127.0.0.1` and the Compose service `postgres` are
  accepted, and never on Vercel.
- TLS options in the address are refused.
- Without a usable setting the server starts and answers 503 for storage.
- `REDIS_URL`, `TEST_REDIS_URL` and the `KV_*` settings are no longer read.

## Test database guard

Tests and `server/db/local.js` refuse to run unless all of these hold. The first two are
checked before connecting, the third before changing anything. These databases are reachable
only locally and need no password:

1. The host is `localhost` or `127.0.0.1`. The Compose host `postgres` is accepted only for
   the database `bibref_local`.
2. The database name is `bibref_local` (setup only) or `bibref_test_` followed by 16
   hexadecimal characters.
3. The database contains no schema of another application, except the stand-in created by
   the boundary test itself.

## Setup files

- All files work for an account limited like Supabase's `postgres`: no superuser, but allowed
  to create roles.
- `001-storage.sql` creates the roles and schema. Repeating it changes nothing.
- `schedule.sql` adds the job `bibref-cleanup`, every six hours. Repeating it keeps one job.
- `schedule.undo.sql` removes only that job, if it exists.
- `001-storage.undo.sql` removes schema `bibref` and the three roles. It stops with an error
  if any object outside `bibref` depends on them; it never removes such an object.
- None of them touches `supabase_migrations` or other schemas.
- No file contains a password. The login is created without one and cannot be used until the
  maintainer sets it.

## Rollout

Every step marked **Approval** needs a new, specific yes from the maintainer.

| Step | Action | Continue only if |
|---|---|---|
| 1 | All checks pass on GitHub Actions; the change is reviewed and merged | Merged commit contains the security update and no Q&A code |
| 2 | **Approval.** The maintainer runs `001-storage.sql`, sets the login password, then runs `schedule.sql` in Supabase | Read-only checks confirm permissions, connection limit, one bibref job, and unchanged schemas, tables, rights and migration history of the other applications |
| 3 | **Approval.** The maintainer adds the secret to Vercel; the uninstalled Redis resource is disconnected from this project | Settings list shows the new secret name and no `KV_*` or `REDIS_URL` |
| 4 | **Approval.** Deploy a private preview | Preview checks pass; connections use the new login, stay within the limit and have its time limits |
| 5 | **Approval.** Build production without publishing it, check it, then publish that exact build | Lookup, session restore, security update and SC-007 pass before publishing, and the basic check passes again on the public address |
| 6 | Within 24 hours, confirm a successful cleanup run | The job record shows success |

Passwords are entered by the maintainer directly in Supabase and Vercel, never in chat,
commands or files.

## Stopping and undoing

- Before step 5, stopping leaves the public site as it is now.
- After step 5, there is no working older version. The first response to a serious fault is
  to fix forward. If data is at risk, the maintainer can disable the login:
  `ALTER ROLE bibref_server_login NOLOGIN;`. The page then loads and reports unavailable
  storage once existing connections have ended.
- To remove everything: disable the login, run `schedule.undo.sql`, then
  `001-storage.undo.sql`. This deletes all bibref sessions and needs explicit approval.

## After a restore of the shared project

A restore returns bibref to an earlier time together with the other applications.

1. Expired sessions and limits stay unusable without any action.
2. Sessions deleted after the backup may reappear until they expire. Run `cleanup` once.
3. Check that the login, its password, the connection limit and the cleanup job are correct.
4. Run the basic deployment check.

Supabase's backups may contain deleted sessions for their normal retention period.
