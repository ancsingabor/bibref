# Quickstart: Checking Reliable Q&A Citations

None of these steps makes a paid call. Database and browser checks run on GitHub Actions; no local Docker is needed.

## Prerequisites

- Node.js 24 or later
- `npm --prefix server ci`
- For step 3: the private corpus, frozen cases, article bindings and prices

## 1. Fast local checks

```bash
npm --prefix server test
```

These include database tests that need `TEST_DATABASE_URL`. To run only the Q&A tests:

```bash
node --test server/test/qa-*.test.js
```

Expected: all pass, covering complete and exact passages, rejected references, the objection rule, all five reasons, and hostile text.

## 2. Full checks on GitHub Actions

Push the reviewed commit to a `ci/<name>` branch. The repository is public, so check the commit for private data first, and ask the maintainer before pushing.

Expected: all four `server` jobs pass, including:
- the Q&A database scenarios, with allowed and refused reasons, owner-only totals and unchanged settlement;
- the browser scenarios, with exact quotations, marked gaps, labeled translations and a receipt saved in the old format;
- the existing terminal, Python and storage checks.

## 3. Private readiness check

Run the command in the [readiness contract](contracts/readiness-check.md) with private paths.

Expected: every check says `pass` and the exit code is 0. Compare with the prototype totals in [research.md](research.md).

## 4. Check the page with test data

```bash
node server/node_modules/playwright/cli.js install chromium
node server/test/qa-browser.mjs
```

This starts its own temporary server and needs no database. Expected: all scenarios pass. Answers show complete quotations with article, role and link; a declined question shows the normal message and no reason.

## 5. Before a paid evaluation

Not part of this feature's implementation. It needs, in this order:
1. steps 1–3 passed on the same commit;
2. new private case limits and an updated private ledger adapter;
3. a current price review;
4. a SpecGuard selection and the maintainer's explicit approval for one attempt.
