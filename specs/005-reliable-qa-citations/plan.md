# Implementation Plan: Reliable Q&A Citations

**Branch**: `005-reliable-qa-citations` | **Date**: 2026-12-24 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/005-reliable-qa-citations/spec.md`

## Summary

The server splits each approved article into complete, numbered passages. The model returns claims that name passage IDs; the server turns those IDs into exact quotations, roles and links. Positions, hashes and citation objects disappear from what the model writes. Each withheld answer stores one text-free reason, and a free command checks passages, retrieval and limits before any paid run.

Offline measurements on the approved source and all 60 frozen cases support this design (see [research.md](research.md)): no source text is lost, all 50 expected articles are still found, and every case fits the existing limits.

## Technical Context

**Language/Version**: JavaScript (ES modules) on Node.js 24; PL/pgSQL. The Python corpus builder is unchanged

**Primary Dependencies**: Existing only: `express`, `pg`, `js-tiktoken`. No additions

**Storage**: Supabase PostgreSQL, schema `qa`; one new column, one changed function, one owner-only view. The Q&A schema has not been applied to the shared project

**Testing**: `node --test`, disposable PostgreSQL 17 and Chromium on GitHub Actions; the private-corpus check runs locally

**Target Platform**: Existing hosted Node.js server, with Q&A disabled

**Project Type**: Web service with static browser pages

**Performance Goals**: No new calls. Existing 30 s and 20 s stage limits and the 60 s question limit stay

**Constraints**: Generation 7,000 input / 1,200 output tokens; verification 5,000 / 300; $0.70 and 200 requests per evaluation; $10 per month; receipts up to 64 KiB

**Scale/Scope**: 181 articles, 1,516 sections and about 5,000 passages; 60 frozen cases

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Before research | After design |
| --- | --- | --- |
| I. Existing interfaces | Pass | Pass. CLI, Qt, WASM, engine and terminal code are not touched |
| II. Ownership and isolation | Pass | Pass. Receipt ownership and signed requests are unchanged |
| III. State and uncertain outcomes | Pass | Pass. Dispatch, settlement and no-retry rules are unchanged |
| IV. Bounded resources | Pass | Pass. Limits are unchanged; tests use disposable databases; only the `qa` schema changes |
| V. Privacy | Pass | Pass. Reasons are fixed words; private cases stay outside the repository |
| Delivery | Pass | Pass. No deployment, activation or production database change |
| Verification workflow | Pass | Pass. SpecGuard prepare runs before implementation; a paid attempt needs its own approval |

There are no violations to justify.

## Design

1. **Passages** (`server/qa/passages.js`, new). A fixed rule splits section text into complete sentences and joins very short ones to a neighbor. It runs when passages are needed, so the approved corpus file and its version stay the same.
2. **Drafting** (`provider.js`, `service.js`). The model receives passages as `[id, text]` and returns claims with passage IDs. The server assigns claim and citation IDs.
3. **Checking** (`evidence.js`). The server resolves IDs only against passages offered for this question, applies the objection rule, and builds the existing receipt format. Neighboring passages are joined; gaps are marked.
4. **Verification** (`service.js`). The verifier sees the full cited articles, but only cited passages carry IDs. Quotations are not sent twice. This is what makes the largest cases fit.
5. **Reasons** (`service.js`, `store.js`, `003-reasons.sql`). `finish` stores the reason with the operation. It never enters the receipt or the response.
6. **Readiness** (`server/test/qa-readiness.mjs`, new). A free command checks the private corpus and cases, prints totals only, and can write new per-case limits to a private file.
7. **Evaluation runner** (`server/test/qa-live.mjs`). It records the reason per case in private evidence. A reply cut off at the output limit, or a request counted as too large, counts as unanswered but no longer stops the whole run; other failures still stop it.

Contracts: [passages and drafts](contracts/passages-and-drafts.md), [withheld-answer reasons](contracts/withheld-reasons.md), [readiness check](contracts/readiness-check.md). Data: [data-model.md](data-model.md).

## Project Structure

### Documentation (this feature)

```text
specs/005-reliable-qa-citations/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── passages-and-drafts.md
│   ├── withheld-reasons.md
│   └── readiness-check.md
├── checklists/requirements.md
└── tasks.md                    # created later by /speckit-tasks
```

### Source Code (repository root)

```text
server/
├── README.md                   # new migration, reason totals, readiness check
├── qa/
│   ├── passages.js             # new: splitting, IDs, model views
│   ├── provider.js             # draft and verdict formats, instructions, size flag
│   ├── evidence.js             # resolve IDs, build citations, check verdicts
│   ├── service.js              # flow and reasons
│   ├── store.js                # pass the reason to the database
│   ├── config.js               # schema version 2
│   └── migrations/003-reasons.sql   # new
└── test/
    ├── qa-passages.test.js     # new
    ├── qa-readiness.mjs        # new: private check
    ├── qa-readiness.test.js    # new: same checks on public test data
    ├── qa-evidence.test.js, qa-service.test.js, qa-provider.test.js, qa-api.test.js
    ├── qa-live.mjs, qa-live.test.js
    ├── qa-browser.mjs, qa-integration/store.mjs
    └── fixtures/qa/article.js
```

**Structure Decision**: Extend the existing `server/qa` modules. Only splitting gets a new module, because drafting, checking and readiness share it. `server/public/qa.js`, `api.js` and `retrieval.js` need no change.

## Order of Work

1. Passages and their tests, then the free check against the private corpus. Stop if a passage or limit check fails.
2. Draft format, checking and verification.
3. Reasons and the migration.
4. Runner, browser checks and documentation.
5. Full checks on GitHub Actions, then the local readiness check.

A paid evaluation is not part of this plan's work.

## Risks

- **Answer quality is unproven.** This removes the likely main cause, but the paid evaluation may show others. The reasons will make them visible.
- **Two cases are close to the verification limit.** They leave room for 991 and 1,297 tokens of draft; the largest November draft needed 541. A much longer draft would be withheld as "size limit".
- **The objection rule may still reject drafts.** The model must cite the reply together with the objection. The instructions say so, and the server will not repair it.
- **Per-case limits must be recalculated.** November's generation limits match the old request exactly. New ones go in a private file; the frozen questions do not change.
- **Private evaluation files need updating.** The private ledger adapter must use the new migration before a paid run.

## Complexity Tracking

No constitution violations.
