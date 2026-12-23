# Contract: Database functions and permissions

## Roles

| Role | Can log in | Rights |
|---|---|---|
| `bibref_owner` | No | Owns schema `bibref` and everything in it |
| `bibref_runtime` | No | Use schema `bibref`; execute the server functions below |
| `bibref_server_login` | Yes, at most 10 connections | Member of `bibref_runtime` only |

- No role can bypass row security, create roles or create databases.
- The login has a 4-second statement limit, 2-second lock limit and 5-second limit for idle
  transactions. These are defaults of the login, so they should also apply through the
  pooler; the preview check must confirm it.
- Default execute rights for everyone are withdrawn from every function.
- `anon`, `authenticated` and `service_role` get no rights. Row security is on for every
  table without any policy, as a second barrier.
- Functions run as `bibref_owner` with a fixed search path and full object names. None
  builds SQL from input.
- Only the cleanup job may call `cleanup`; the server login may not.

## Server functions

Each call is one transaction. A few internal helper functions exist too; the server login
cannot execute them. Expected refusals are returned as a code, not raised as
errors. Any raised error means storage is unavailable.

| Function | Used for | Refusal codes |
|---|---|---|
| `ready` | Setup version range and database time | – |
| `session_create` | New session | `storage_full` |
| `session_get` | Open a session; recover an expired lease | `not_found` |
| `session_remove` | Delete an idle session | `not_found`, `busy` |
| `command_claim` | Accept, repeat or refuse a command | `not_found`, `request_id_reused`, `busy`, `closed`, `timeout`, `operation_limit`, `output_limit`, `incompatible_version`, `stale_revision`, `capacity`, `daily_budget`, `storage_full` |
| `command_poll` | Has the command been cancelled or lost its lease? | – |
| `command_cancel` | Request cancellation | `not_found` |
| `command_finish` | Save the outcome | `lease_lost`, `cancelled`, `not_found`, `stale_revision`, `storage_full` |
| `rate_take` | Count a request in one or two windows | `rate_limit` with window name and seconds to wait |
| `usage_read` | Aggregate usage | – |
| `activity_touch` | Anonymous activity | – |
| `run_create` | Start a Python run | `not_found`, `closed`, `incompatible_version`, `stale_revision`, `busy`, `storage_full` |
| `run_end` | End or cancel a run | `not_found` |
| `run_seal` | Keep only the last outcome for 60 seconds | `not_found` |

Required behavior:

- Checks run in the order used today, so one request gets the same code as before.
- Wrong owner, unknown and expired all return `not_found`.
- `rate_take` checks every window before counting in any.
- `command_finish` with a new state fails with `cancelled` if cancellation came first. The
  server then records a failed outcome without a new state.
- Limits come from server configuration as arguments, as today. The login is trusted to
  pass them; it cannot change stored counters any other way.
- For Python runs, `command_finish` also adds the operation's output size to `run_bytes`. A
  failed or cancelled operation closes the run and clears its state.
- No function returns another owner's identifiers. `usage_read` returns totals only.

## JavaScript contract

- `Store` and `PythonStore` keep their method names, arguments, results and `ApiError` codes.
  `eval`, `lock` and `cancelKey`, which expose Redis details, are removed.
- `store.run(name, args)` is the only call to the database. `store.run.close()` closes it.
- A database error becomes `storage_unavailable` (HTTP 503). Its text, code, query and
  address never reach a response or log.
- No automatic retry. A broken connection is discarded, and the next request may open a new
  one.
- Limits on waiting: 3 seconds to connect and 5 seconds for an answer. All storage calls
  made before a request is answered or a command starts share a total of 9 seconds.
- Readiness is checked before the first use and then at most once a minute. A failure is not
  remembered, so recovery is immediate.
