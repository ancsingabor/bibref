# Data Model: Supabase storage

All objects are in schema `bibref`. Times are Unix milliseconds supplied by the server,
matching the values the application already uses. "Live" means not yet expired.

Two names keep deployments apart, as today:

- **space**: separates sessions, for example production, preview, local or one test.
  Python runs use the parent's space plus `:python`.
- **scope**: groups shared limits. Preview and production use the same scope.

## Tables

### `setup`

One row: `version`, `min_server_version`, `applied_at`. The server accepts the setup only if
its own version is within this range.

### `limit_scope`

`scope` (key). Locked before any decision about slots, daily time or capacity.

### `session`

| Field | Meaning |
|---|---|
| `space`, `id` | Key |
| `scope` | Whose capacity it uses |
| `owner` | Anonymous browser owner |
| `engine_version` | Engine that created it |
| `revision` | Increases with every recorded outcome |
| `state` | Clipboards and settings, as text |
| `closed` | No more commands |
| `created_at`, `last_active_at`, `expires_at` | Times |
| `parent_id`, `run_deadline`, `run_bytes`, `run_ended`, `run_released` | Python runs only |

Rules:
- At most one unreleased live Python run per parent session.
- Live sessions in a scope, times the 2.25 MiB slot size, never exceed 200 MiB.
- Terminal sessions live seven days from last use. Python runs live 12 minutes 30 seconds,
  and a stopped run keeps its last outcome for 60 seconds.

### `command_record`

| Field | Meaning |
|---|---|
| `space`, `session_id`, `revision` | Key; removed with the session |
| `request_id` | Unique within the session |
| `command` | Compared when a request is repeated; kept as JSON text |
| `body` | Complete record shown to the visitor, as text |

Rules:
- Keep the newest 100 records (256 for Python) and at most 2 MiB, measured as the JSON
  list sent to the browser.
- An oversized record is stored without its output but keeps its outcome.
- State plus history must fit in one 2.25 MiB slot.

### `lease`

The reservation for one running command.

| Field | Meaning |
|---|---|
| `space`, `session_id` | Key; at most one per session |
| `scope`, `token` | Shared limit and proof of ownership for the worker |
| `request_id`, `command`, `started_at`, `deadline` | The running command |
| `expires_at` | Deadline plus 30 seconds |
| `day`, `reserved_ms` | UTC day and time charged |
| `cancelled` | Set by the visitor |

Rules: at most two live leases per scope. A lease and its daily charge are created together.

### `usage_day`

`scope`, `day` (key), `charged_ms`. Reserved time for a day is the sum of its live leases;
consumed time is the charge minus that sum. Kept for two days.

### `rate_window`

`bucket` (key), `used`, `expires_at`. A window starts with its first request and is never
extended by later ones. Buckets contain hashed network
identifiers or, for session creation, the anonymous browser owner ID, as today.

### `activity`

`scope`, `browser_id` (key), `seen_at`. Updated at most once a minute per browser; at most
10,000 per scope; counted for 15 minutes.

## State changes

### Running a command

```text
idle ──accept──> leased ──finish──> idle (revision + 1, record added)
                   │
                   ├──cancel──> leased, cancelled ──finish as failed──> idle
                   └──expiry──> idle (revision + 1, "interrupted" record)
```

| Event | State kept | Daily time |
|---|---|---|
| Completed | New state | Unused time returned to the lease's day |
| Failed or cancelled | Previous state | Unused time returned to the lease's day |
| Failed or cancelled Python operation | Cleared; the run closes | Unused time returned to the lease's day |
| Interrupted | Previous state | Full reservation stays charged |
| Late result after expiry | Previous state | Refused; nothing returned |

An expired lease becomes an interrupted record when the session is next opened or used, or
during cleanup. Whichever comes first does it; the other finds nothing to do.

### Python run

```text
created ──operations──> ended by visitor ──> deleted
                    ├──> failed or stopped ──> released, last outcome kept 60 seconds
                    └──> deadline passed ──> expired
```

Saving a Python operation adds its output size to `run_bytes` in the same transaction. No new
operation is accepted once the total reaches 2 MiB.

If a run ends while an operation is active, the operation is cancelled first and the run
stays until that operation is recorded or expires.

## Locking order

1. `limit_scope`
2. Parent `session`, then Python `session`
3. `lease` and `command_record`
4. `usage_day`

`rate_window` rows are locked separately, in alphabetical order, and never together with
the rows above.

## Cleanup

Every run, up to a million rows per table: interrupt expired leases, delete expired sessions with their
records, then expired rate windows, activity older than 15 minutes and usage days older
than two days. Rows locked by a visitor are skipped until the next run.
