# Validation Guide: Supabase storage

These commands describe the finished feature. They do not exist yet, and this guide does
not authorize running them, changing the shared project or deploying. Results from
development runs are not SpecGuard acceptance evidence.

## Local site

```sh
docker compose up --build -d
```

Expected: <http://localhost:8090/> works with a local PostgreSQL that keeps sessions between
restarts. No account or shared credential is needed. `docker compose down -v` deletes only
this local data.

## Automated checks

The maintainer's computer does not run containers, so these run on GitHub Actions. Push to
`ci/<name>` or open a pull request.

```sh
export TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/bibref_test_0123456789abcdef
export BOUNDARY_DATABASE_URL=postgres://postgres@127.0.0.1:55433/bibref_test_0123456789abcdef
npm --prefix server ci
npm --prefix server test
node server/test/database-boundary.mjs   # uses its own database server
python3 server/test/python-compat.py
node server/test/usage-browser.mjs
node server/test/python-runtime-browser.mjs
```

The workflow then builds the container and runs the terminal, cancellation and Python
browser checks against it, as today.

## What to expect

| Scenario | Expected result |
|---|---|
| Save, restart, reopen | Same clipboards, settings and history |
| Greek, Hungarian, Hebrew, quotes, control characters | Returned exactly |
| Same request twice, or 50 at once through two instances | One execution, one record |
| 50 sessions compete for slots, daily time or capacity | Never above the limit |
| Command across midnight UTC | Unused time returns to the first day |
| Database stopped before, during or after a command | Clear error, no false success, previous state kept, no repeat |
| Server started without a database | Page loads; recovers when the database returns |
| Expired rows still present | Not readable or counted; removed by cleanup |
| bibref login reads tables or another schema | Refused, except the documented `net` exception |
| Browser roles use `bibref` | Refused |
| Setup applied twice, then undone | Stand-in application and its history unchanged |
| Test pointed at another database | Refuses before changing anything |

Development result, 2026-12-23: every scenario above passed on GitHub Actions with a disposable
PostgreSQL 17, the real native engine and all six modules. This is not the final acceptance
run. Supabase itself, its pooler and its scheduler are checked only at rollout.

Rules behind these results are in [data-model.md](data-model.md) and
[contracts/storage.md](contracts/storage.md).

## Search for leftovers

```sh
git grep -nwiE 'redis|upstash|KV_REST[A-Z_]*|REDIS_URL' -- . ':!specs' ':!.agents'
```

Expected: only the constitution's historical sentence. The excluded `.agents` match is an example inside an unmodified Spec Kit
file.

## Deployed site

Follow the rollout table in [contracts/operations.md](contracts/operations.md). After each
approved deployment, from `server/`:

```sh
BIBREF_WEB_URL=https://DEPLOYMENT node test/deployment-check.mjs
BIBREF_WEB_URL=https://DEPLOYMENT node test/browser.mjs
```

The deployment check will also open one session 20 times after a warm-up and report how many
openings took at most 2 seconds. At least 19 must.
