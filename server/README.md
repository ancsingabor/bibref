# Server-based bibref

The fork's canonical/default base is `feat/server-web-vercel`; `bibref-server`
names the Vercel project. New PRs target the fork base, independently of upstream.
On 2026-10-15 the Vercel project had no Git integration/production branch configured;
its production target recorded commit `598975e615061c58ada69399755b8b519ea5aaff`.
Do not infer deployment status from a branch name or deploy without an explicit request.

The [optional Python workspace](PYTHON.md) runs Python in the browser while
native searches stay on this server. It is disabled unless
`BIBREF_PYTHON_ENABLED=1`; default deployments retain the terminal alone.

This hosted variant keeps all six SWORD modules and the Greek caches on the
server. The browser provides the terminal and optional Python editor; commands use the original native
processor through its optional JSON-lines interface. Standard CLI and WASM
builds still default to `BIBREF_JSON=OFF`.

## Local development

From the repository root:

```sh
docker compose up --build -d
```

Open http://localhost:8090/. Compose uses a local PostgreSQL with a persistent
volume, a development-only cookie key, and a read-only application container.
Use `docker compose down` to stop it; `docker compose down -v` also removes the
local session data.

For tests, use a disposable local PostgreSQL 17 without a password requirement:

```sh
docker run -d --name bibref-test -p 127.0.0.1:55432:5432 -e POSTGRES_HOST_AUTH_METHOD=trust \
  -e POSTGRES_DB=bibref_test_0123456789abcdef postgres:17-alpine
export TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/bibref_test_0123456789abcdef
npm --prefix server ci
npm --prefix server test
node server/node_modules/playwright/cli.js install chromium
node server/test/browser.mjs
```

Tests refuse any database that is not local, is not named `bibref_test_` plus 16
hexadecimal characters, or holds anything other than bibref. The same checks run on
GitHub Actions for pull requests and for branches named `ci/<name>`. Browser acceptance defaults to
port 8090; set `BIBREF_WEB_URL` for a deployment. Screenshots and JSON results
are written beneath `server/test-results` (ignored by Git). Keep browser test
runs below the public rate limits; the suite performs fewer than 30 commands.

## Vercel

The project is `bibref-server` under `ancsingabors-projects`. Its native container
uses `Dockerfile.vercel`, Frankfurt (`fra1`), Standard memory and an 800-second
project function timeout. The supervisor stops execution after 720 seconds,
including process startup. Vercel's container runtime is currently beta.

`BIBREF_DATABASE_URL` is the server-only address of the [database](#database) login.
`BIBREF_COOKIE_SECRET` is a server-only random secret set separately
for development, preview and production. Preview deployments stay protected by Vercel authentication; production is public.
Never put credentials in public assets,
Docker layers, committed files or command-line arguments.

```sh
vercel deploy --target preview --yes --scope ancsingabors-projects
# Run browser and API acceptance against the resulting preview first.
# Build the production environment without publishing its aliases yet:
vercel deploy --prod --skip-domain --yes --scope ancsingabors-projects
# Verify that production deployment without auth headers, then:
vercel promote PRODUCTION_DEPLOYMENT_URL --scope ancsingabors-projects
```

Sessions are namespaced by `VERCEL_ENV`; global admission and usage limits are
shared across preview and production. Development/testing can use separate
namespaces; tests use unique keys and never delete other data. Changing the
native binary or module inputs changes the engine manifest hash. Existing
incompatible sessions remain readable but cannot execute new commands.

## Database

Sessions, history, reservations and limits live in Supabase PostgreSQL, in a schema named
`bibref`. The project also serves unrelated applications, so the server signs in as
`bibref_server_login`, which may only call bibref's own functions. It cannot read tables,
change the structure or use more than 10 connections in total. Supabase opens its internal
`net` schema to every login; this server never uses it.

### Setup

The maintainer runs these files in Supabase's SQL editor. Each may be repeated, and none
touches other schemas or the shared migration history.

1. `db/001-storage.sql` creates the roles, schema and functions.
2. Set the login's password with `python3 -I server/db/new-password.py` in a Terminal window
   (macOS). It puts a random password on the clipboard for your password manager, then the SQL
   command to run in the SQL editor. The command contains only a SCRAM verifier, because Supabase
   logs `ALTER ROLE` commands. Never run one with the plain password.
3. `db/schedule.sql` removes expired data every six hours. It needs `pg_cron`.
4. Copy the address of the shared pooler in transaction mode from Supabase's Connect dialog.
   Replace its user `postgres` with `bibref_server_login`, keeping the part after the dot.
   Store it in Vercel as the secret `BIBREF_DATABASE_URL`.

Connections are always encrypted and verified with Supabase's public root certificate in
`certs/supabase-root-2021.crt`. It comes from Supabase's official download, expires on
2031-04-26 and has the SHA-256 fingerprint
`80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`.
Addresses with options such as `sslmode` are refused.

### Undo

To stop access, run `ALTER ROLE bibref_server_login NOLOGIN;` and wait for open connections to
end. To remove everything, including all sessions, then run `db/schedule.undo.sql` and
`db/001-storage.undo.sql`. The undo stops without changes if anything outside bibref depends
on it.

### Outages

If the database is missing, unreachable or set up for another server version, the page still
loads and requests that need storage return `storage_unavailable` (HTTP 503) within 10
seconds. The server recovers without a restart. It never repeats a call whose answer was
lost: a command does not start without confirmed admission, and a result that could not be
confirmed is not reported as success. Such a session may stay busy for up to 12 minutes and
30 seconds, after which it records an interruption.

### After a restore of the Supabase project

Expired sessions stay unusable. Deleted sessions may reappear until they expire. Run
`select bibref.cleanup();`, check the login, its connection limit and the `bibref-cleanup`
job, then run `test/deployment-check.mjs`. Supabase's backups may keep deleted sessions for
their normal retention period.

## API and execution semantics

- `GET /api/meta`: engine/module versions, notices, completion vocabulary, limits.
- `GET /api/usage`: aggregate slot occupancy, configured limits, current UTC-day
  consumed/reserved/available milliseconds, approximate active browsers, server
  timestamp and next UTC reset timestamp. No ownership or execution identifiers.
- `POST /api/activity`: same-origin JSON `{ "browserId": "<anonymous UUID>" }`.
  Returns only `{ "ok": true }`; no session creation or native execution.
- `GET /api/health`: process/storage availability.
- `POST /api/sessions` with `{}`: create an anonymous session.
- `GET /api/sessions/:id`: resume state/history and discover a running command.
- `DELETE /api/sessions/:id` with `{}`: delete an idle session.
- `POST /api/sessions/:id/commands` with `{requestId, revision, command}`:
  stream `accepted`, `output`, `heartbeat`, then `completed` or `failed` events
  over SSE. Completed duplicates return `recorded`; running duplicates return
  `running`. Use a UUID request ID and never blindly retry uncertain requests.
- `GET /api/sessions/:id/commands/:requestId`: retrieve the recorded outcome.
- `POST /api/sessions/:id/commands/:requestId/cancel` with `{}`: request cancellation.

Browser ownership uses a signed HttpOnly, SameSite cookie; Secure is enabled on
Vercel. Mutations require same-origin JSON requests. Session IDs alone do not
grant access. Each tab keeps its own session ID; this browser's recent-session
list contains identifiers only. No accounts or cross-device sharing are included.

The bridge restores clipboards and settings in an isolated native process.
The subprocess receives no database/cookie/Vercel credentials and has a 512 MiB
address-space limit. Fingerprint analysis rejects non-a-z clipboard contents
in the hosted interface instead of indexing native arrays out of bounds.
Only a successful command can commit changed clipboard/settings state, guarded by a revision and
lease token. Errors, cancellation, output limits and crashes retain the preceding
snapshot. Outcome checkpoints advance the session revision even on failure,
so an old request cannot silently re-execute after its retained history expires.
Oversized history records retain the outcome/request ID with an explicit
truncation notice rather than silently losing deduplication. `quit` closes the hosted session; New Session starts a fresh one.
Expired leases record an interrupted outcome and do not replay the command.

Resource defaults:

- Two concurrent commands globally, one per session.
- 30 submissions/minute/IP and 120 API requests/minute/IP.
- 30 new sessions/hour per signed browser owner, plus 120/hour/IP as a broader
  safeguard. Tabs sharing the ownership cookie share the browser limit; separate
  browsers on one network have independent normal allowances. Clearing or forging
  cookies cannot bypass the IP cap. Both session buckets are checked atomically;
  a browser-limit rejection does not consume network session allowance.
- Rate-limit errors identify the action/browser-or-network scope and return
  the remaining window as `Retry-After`, `retryAfter` (seconds), and `retryAt` (Unix
  milliseconds). The browser shows the retry time in its local timezone. These
  per-browser/IP windows are separate from the shared UTC execution allowance.
- 64 KiB command input, 256 KiB per clipboard, 2 MiB command output.
- Seven-day sliding session expiry; newest 100 commands and at most 2 MiB of history.
- 200 MiB global session capacity, conservatively reserved in 2.25 MiB slots.
- One hour of aggregate execution daily (UTC): reserve the full command deadline
  before starting and refund unused time after completion. Interrupted servers
  retain their reservation conservatively. New execution pauses when admission
  cannot reserve enough allowance; the UI/history remain accessible.
- Cancellation checks every two seconds, SSE heartbeats every ten seconds;
  disconnected clients are cancelled after a ten-second grace period.

Rate controls and admission bound useful execution, not total monetary spending
or all incoming internet traffic. The database shares
its project's limits; Vercel CPU, memory, bandwidth and builds still consume the team's allowance.
Logs contain status, error category and duration, not commands, verses or clipboards.
Do not use team-wide auto-pause settings to protect this project at the expense
of unrelated applications. A project-scoped Vercel rule, "bibref resource usage
and server errors", notifies team owners of high-severity CPU/duration/bandwidth/
invocation anomalies and API 5xx anomalies. It is usage monitoring, not a
project-specific currency cap. No team-wide rule or spending limit was modified.

## Module notices

Module pins and archive checksums are documented in `docker/cli/web/README.md`.
The server preserves configs, including copyright notices, and publishes source
links at `/notices.html`. Scientific-use attribution does not grant additional
rights; backend hosting does not itself settle permission for public text serving.
The browser receives requested results, including raw Greek book output where
requested and within technical limits; no corpus download endpoint exists.

## Acceptance results (2026-10-13)

The native Docker build and six-module smoke tests passed. Automated API, storage
and subprocess tests cover ownership, revisions, deduplication, concurrency,
cancellation, stale leases, budget admission, expiry, quotas, malformed output,
crashes and deadlines. The five archive validation tests remain passing.

Chromium passed 23 terminal checks locally and against a protected Vercel preview:
all requested Hungarian/Hebrew and existing-module lookups, Greek clipboard
comparison, tokens/search, an underscored book, real Tab completion, multiline
Statement paste, SVG, refresh/resume and escaping hostile clipboard text.
Hebrew ordering and SVG were visually inspected. No browser errors occurred.
Terminal code/style assets retain a 500 KiB browser acceptance budget; the book
example catalogue has a separate 384 KiB data budget. No WASM, module ZIP or
corpus request occurs. The isolated local acceptance fixture allows 1,000 API
requests/minute for its batched browser suites; production retains 120, with rate
enforcement covered independently in isolated store/API tests.
Local readiness was approximately 0.3 seconds; the first measured preview
readiness was approximately 1.1 seconds, with a sample HunRUF lookup taking
approximately 0.6 seconds over the network. Measurements depend on network,
cache state and platform cold starts. The production-environment build also
passed the 23 checks without authentication headers: approximately 0.8 seconds
to readiness and 0.55 seconds for a Hungarian lookup. A real nearest12 run
was cancelled from the browser in approximately two seconds and retained both
clipboards. API/subprocess/storage checks total 13 passing tests.

## Python examples from the book

The Python editor includes both code examples from `bibref-hu-20260812+.pdf`:
exercise 2.1 (p. 22), counting Matthew 1 names in the LXX, and exercise 2.5
(p. 45), finding the nearest passages to Matthew 5:31 in Leviticus, Numbers,
and Deuteronomy. The examples preserve the book’s inputs and operations, with
source comments, browser-ready indentation, Unicode Greek in the Matthew 5:31
input (the PDF extracts its Greek font as ASCII), and an English explanatory comment.
The whole-book searches can take several minutes; Stop cancels a running script.
A nearest match is a similarity result, not evidence of a quotation: the book
discusses these particular matches as false positives.

## Book examples and diagram inspection

The workspace's **Book examples** library searches a checked-in catalogue by
chapter, passage, exercise, command, and page. Terminal runs create a fresh session,
apply included prerequisites and SVG setup, and stop on the first failed,
cancelled, or uncertain command. Python examples load into the editor for review.
The appendix's full-corpus shell script is download-only because its memory and
time requirements exceed server limits. See `book/README.md` to rebuild the catalogue.

SVG output events optionally include `fragments`: entries with an SVG `id`,
`kind` (`quotation`, `introduction`, or `unquoted`), `module`, `book`, exact
`reference`, one-based inclusive `start`/`end`, `length`, normalized `greek`,
parent `passage`, and linked block IDs in `matches`. IDs are scoped to each SVG
instance in the browser. Old events remain inspectable through existing tooltips.

`POST /api/sessions/:id/context` accepts `{ "book": "Isaiah", "verse": "7:14" }`
and returns `{ "module": "HunRUF", "book": "Isaiah", "verse": "7:14", "text": "…" }`.
It requires the session owner's cookie and same-origin JSON. Each lookup uses a
separate ephemeral job under the existing execution, capacity, and command quotas;
it never updates the reader's clipboards, settings, revision, or command history.
The client requests only verified mappings from the book catalogue. Missing
modules/references do not prevent exact Greek inspection.

Verification:

```
npm test
BIBREF_WEB_URL=http://127.0.0.1:8092 node test/book-browser.mjs
# In the engine build image, with the server directory mounted at /source/server:
cd /source/build && python3 /source/server/test/book-native.py
```

## Shared usage strip

The disclosure below the header shows approximate occupied slots and daily
allowance available, with consumed time, full outstanding reservations, recent
browser activity and the UTC reset in local time inside. Preview and production
share these resources. This is advisory: commands reserve their full configured
deadline, so available milliseconds do not guarantee admission or a command
count. Completion refunds unused time to the original admission day, even across
midnight. Expired/interrupted leases retain the full charge when unused time
cannot be confirmed; reservation details expire with the admission lease. Jobs
started by older server versions without reservation metadata appear as charged
rather than separately reserved until they finish or expire.

Usage refreshes once per minute in visible tabs and after local command outcomes
(coalesced to at most one refresh per five seconds). Hidden tabs stop polling;
snapshots older than 90 seconds or past their UTC reset are marked stale. Failed
requests show unavailable/last-known metrics and never disable command input.
Countdowns use the server timestamp and local elapsed time. There is no waiting
queue or fairness guarantee; retry capacity rejection shortly, and allowance
rejection after refunds or the daily reset.

Activity requires visible pointer, keyboard or command interaction. A separate
anonymous localStorage UUID deduplicates tabs (with a per-tab fallback if storage
is blocked); Web Locks serialize reports where supported. Reports are throttled
to once per minute per browser, and idle tabs never renew activity. The database
keeps anonymous timestamps, counts those from the last 15 minutes, keeps at most the
most recent 10,000 browsers and removes old ones on new activity or scheduled cleanup. Counts are approximate browsers, never people, accounts,
sessions or IP addresses. This identifier grants no session access.

Run `node server/test/usage-browser.mjs` for focused Chromium acceptance against
an ephemeral local HTTP app and isolated local test database. Its deterministic
runner tests the UI/API flow without requiring native corpus installation; it
does not enable the Python workspace. Screenshots go to `server/test-results/`.

### Risk-selected verification groups

The finite case inventory and expected outcomes are defined in
[verification contracts](../specs/002-strengthen-hosted-verification/contracts/verification.md).
These checks extend existing suites; missing prior assertions identified coverage
questions, not demonstrated application defects. No runtime remediation is included.

| Group | Gap and observation | Positive controls | Limits |
| --- | --- | --- | --- |
| G1: HTTP ownership, 40 cases | Ten terminal/context/enabled-Python route families each exercise owning, other valid, missing and malformed cookies. Denials assert 404, no protected response fields/IDs, no extra runner invocation, and unchanged saved session/run, lease and cancellation state. | Fresh owner read/delete/submit/receipt/context/create/operate/cancel/end cases; cancellation/end use controlled paused leases. | Synthetic local owners and database fixtures; rate accounting, cookie renewal and TTL renewal are outside protected-state comparisons. A paused lease is not proof of OS process cancellation. |
| G2: cookies/origin/input, B01–B24 | Signed expired and tampered cookies, origin/type/parser boundaries, IDs/revisions/NUL, multibyte byte limits, cookie attributes, context validation, sanitized storage failure. Rejections assert no extra runner call or protected-state change. | Valid origin/JSON, exact byte limit, valid command after rejection, local and simulated secure issuance. | Finite inputs, not exhaustive fuzzing; header simulation does not prove browser cookie enforcement or production proxy configuration. |
| G3: native adapter, N01–N11 | Actual executeNative with controlled subprocess writes/errors checks framing and error categories; hosted failures retain clipboard/settings, record failure receipts, advance revision and release active work. | Valid split/coalesced output and terminal result. | OS read chunk boundaries are nondeterministic. Fixtures use memoryLimit=false; no claim about Linux prlimit enforcement, real module corpus or native numerical correctness. Duplicate terminal/schema/metadata completion questions receive bounded source review rather than invented rejection rules. |

Supporting evidence reuses the complete server/store/Python API suite, including
existing crash, malformed JSON, cancellation/process-group, deadline, output-limit
and credential-sentinel checks. Python compatibility uses a fake engine. Usage
browser coverage uses a fake runner; Python runtime browser coverage uses a mocked
operation bridge across Chromium, Firefox and WebKit. These do not establish safe
execution of arbitrary Python, full enabled-Python browser integration or real-engine
corpus acceptance. Production-scope `npm audit --omit=dev --json` supplies
point-in-time known-advisory metadata, not exploitability analysis; its advisory
network use and transmitted metadata require concrete disclosure and approval.
No new scanner, broad lint framework, automatic upgrade, production scan or deployment
is part of this feature.

Prepare dependencies in the separately approved isolated Linux copy. Do not run
checks merely because dependencies exist. The final selection requires exact
execution approval and one SpecGuard attempt, then one bounded assessment and a
terminal stop on every outcome. Preserve failures and missing evidence; distinguish
observations from agent judgments and keep maintainer acceptance separate.

## Hosted Aquinas Q&A

Q&A is disabled by default. The terminal and optional Python client use their
existing stores and quotas. A disabled deployment with a configured canonical
origin can link to that origin from `/qa.html`. The image contains the runtime
modules. Mount an independently approved immutable corpus bundle and reviewed
price manifest privately using `BIBREF_QA_CORPUS_PATH` and `BIBREF_QA_PRICE_PATH`.

Before enabling, verify the exact HTTPS origin, trusted immediate proxy peer IPs
(`BIBREF_QA_TRUSTED_PROXY_IPS`), header overwrite behavior, PostgreSQL primary TLS,
durability and restore fencing, corpus rights, provider wrapper overhead and
reviewed price ceilings. `BIBREF_QA_EPOCH` must match Control. The operator sets
`BIBREF_QA_OPERATIONAL_APPROVAL=1` only after those gates are evidenced.
Cookie, binding and receipt keys use `version:base64url` with 32 random bytes per
key and separate key material. Mount credentials only in the server process.

Use a dedicated provider key, foreground Responses requests with `store=false`,
and disable request bodies and parameters in application, proxy, SQL and APM
capture. Verify provider retention for the actual account. Encrypted receipts
expire after 24 hours. Apply restricted backup access, retention, and key
lifecycle to WAL and backups that contain expired ciphertext. Pause admission
before rotation until all affected ticket and receipt windows are accounted for.

If a dispatch is uncertain, preserve the reservation and occupancy. Reconcile
only using reliable completion and usage evidence; never retry that dispatch.
Restore into a disabled epoch, compare durable external records against restored
financial data, and establish that acknowledged reservations and settlements
survived before enabling. A local HTTP timeout alone cannot free paid capacity.

Apply `server/qa/migrations/001-qa.sql`, `002-runtime.sql` and `003-reasons.sql`
in this order as a dedicated migration owner. The Control row uses schema version
2; Q&A stays disabled when the server expects another version. Keep that owner credential outside the app. Grant the hosted
login membership in `bibref_qa_runtime` only. Runtime access is through the
listed SQL functions. Direct table access and owner-only `qa.reconcile` are
denied. Initialize the disabled Control row and the current UTC month together
before the first activation. The disposable integration database uses a local
administrator to set up the schema, then exercises the restricted role.

After independently verifying provider completion and actual usage, an
operator can record the stage confirmation and run `qa.reconcile` under the
migration owner. Reconcile only expired operations whose stages are confirmed
or provably unsent. Review any active halt reason before re-enabling.

Each declined question stores one reason: `no_matching_source`, `size_limit`,
`empty_draft`, `invalid_citation` or `failed_verification`. Visitors never see it,
and it contains no question, source or answer text. Only the migration owner can
read the totals: `SELECT * FROM qa.withheld_reasons ORDER BY day, reason;`

Before proposing a paid evaluation, run the free readiness check. It prints totals
only and contacts no provider. The files are in [test/qa-evaluation](test/qa-evaluation/README.md):

```sh
node server/test/qa-readiness.mjs --corpus "$PWD/server/test/qa-evaluation/corpus.json" --cases "$PWD/server/test/qa-evaluation/cases.json" \
  --bindings "$PWD/server/test/qa-evaluation/bindings.json" --prices "$PWD/server/test/qa-evaluation/prices.json"
```

`--write-bounds /tmp/new-cases.json` also writes the cases with limits for the
current request format. A passing check does not show answer quality and does not
approve a paid run.
