# Tasks: Reliable Q&A Citations

**Input**: Design documents from `specs/005-reliable-qa-citations/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: Required by the specification. Write or adapt the tests first and see them fail for the expected reason.

**Format**: `- [ ] ID [P?] [Story?] Description`. **[P]** means the task touches different files and depends on no unfinished task in its phase.

**Authorization**: This list does not authorize paid calls, pushing, deployment, activation or any change to the shared database. Tasks marked **Approval** each need a new, specific yes from the maintainer. Private questions, answers, article bindings and paths never enter this repository, its logs or CI.

## Phase 1: Setup

- [X] T001 Run the mandatory SpecGuard prepare step. Keep the agreed evidence plan outside the repository, and record only a short public summary (agreement date, covered requirements, stopping rule) in `specs/005-reliable-qa-citations/contracts/verification.md`. Include the rule that an evaluation continues after a `size_limit` failure. Do this before any code change.
- [X] T002 Run `npm --prefix server ci`, then `node --test server/test/qa-*.test.js` and `python3 server/test/qa-corpus.py`, to confirm a passing baseline. Change no dependency in `server/package.json`.
- [X] T003 Before changing any Q&A code, save the current public test answers as `server/test/fixtures/qa/receipts-v1.json`: one English, one Hungarian with a labeled translation, one with two separated spans, and one declined. Use only the synthetic article in `server/test/fixtures/qa/article.js`.

---

## Phase 2: Foundation (blocks all stories)

- [X] T004 [P] Write `server/test/qa-passages.test.js`: abbreviations (including "i.e." and "viz." after dashes and quotes), biblical references, initials, Roman numerals, open brackets and quotes, italics marks, a section with one short sentence, a very long sentence, repeated wording, accented letters and characters outside the basic alphabet. Check that every section can be rebuilt without change and that repeated runs give the same passages.
- [X] T005 Create `server/qa/passages.js` with the splitting rule in `research.md` section 3: "Join a passage under 60 characters to its neighbor. When unsure, do not split." Return `id`, `articleId`, `sectionId`, `start`, `end` "in Unicode code points", and `text` "without white space at the ends". IDs are the short article ID and a number that "starts at 1 in each article and follows source order".
- [X] T006 In `server/qa/passages.js`, add the two model views from `contracts/passages-and-drafts.md`: a drafting view with every passage as `[id, text]`, and a verification view with "IDs only on cited passages". Leave out hashes, edition IDs and positions. Refuse a request in which two articles share a short ID. Cover both views in `server/test/qa-passages.test.js`.
- [X] T007 Create `server/test/qa-readiness.mjs` with argument checks and the corpus, passage and passage-ID checks from `contracts/readiness-check.md`. Paths "must be absolute and outside the repository". Print totals only. Add `server/test/qa-readiness.test.js`, which runs the same checks on public test data and proves that a damaged section, an incomplete passage and a repeated ID each fail.
- [X] T008 Run the passage checks of `server/test/qa-readiness.mjs` on the private corpus and compare them with the totals in `specs/005-reliable-qa-citations/research.md`. Review unusual endings privately. Stop and report if any passage is incomplete or any text is lost.

**Checkpoint**: Every passage of the approved source is complete and exact.

---

## Phase 3: User Story 1 - Read an answer with exact, complete quotations (P1)

**Goal**: The model selects passage IDs, and the server produces quotations, roles and links.

**Independent test**: Prepared drafts produce exact, complete quotations with the right article, role and link, in the existing receipt format.

- [X] T009 [P] [US1] Update `fixtureProvider` in `server/test/fixtures/qa/article.js` to the new draft and verdict formats. Keep the source article unchanged.
- [X] T010 [P] [US1] Adapt `server/test/qa-provider.test.js` to the new formats and instructions. Check that requests contain passage IDs but no hash, edition ID or position, and that a reply with an extra field fails.
- [X] T011 [P] [US1] Rewrite the citation tests in `server/test/qa-evidence.test.js`: exact text for one passage; neighboring passages as one span "with the original white space", including a passage that depends on the one before it; separate spans for gaps; repeated and unordered IDs put into source order; "one citation for each distinct set of passages that a claim takes from one section"; at most 12 citations; joined translations with ` […] ` for untranslated parts; and server-made claim IDs, citation IDs, roles and links.
- [X] T012 [US1] Replace the formats and instructions in `server/qa/provider.js` with those in `contracts/passages-and-drafts.md`. Limits: "Up to 6 claims; 1–6 passages each" and translations "Up to 3; only for a cited passage; one per passage". Tell the model to include the preceding passage when a passage cannot be understood without it. Leave transport, counting, cost and time limits unchanged.
- [X] T013 [US1] Rewrite `validateCandidate` in `server/qa/evidence.js` to resolve IDs only against the passages offered for this question, check each section's recorded hash, and build the existing receipt format. Change `verifiedAnswer` to match verdicts by claim ID and translated passage. Remove the code for positions, hashes and quotations written by the model.
- [X] T014 [US1] Adapt `server/test/qa-service.test.js` to the new formats. Check that a claim is verified against its own passages, that complete cited articles are sent, and that quotations are not sent twice.
- [X] T015 [US1] Update `server/qa/service.js` to use the drafting view for retrieval and generation and the verification view for the cited articles. Keep dispatch, settlement and the size check before verification. Do not change `server/qa/retrieval.js`.
- [X] T016 [US1] Update `server/test/qa-browser.mjs`: exact quotations with role and link, marked gaps, a labeled translation beside its original, and each answer in `server/test/fixtures/qa/receipts-v1.json` displayed as before (FR-016). `server/public/qa.js` should need no change; explain in the task notes if it does.

**Checkpoint**: Q&A works end to end on test data, and old receipts still open.

---

## Phase 4: User Story 2 - Never see an unsupported or misattributed answer (P1)

**Goal**: Every safeguard holds with the new format.

**Independent test**: Each hostile or invalid draft is withheld, and no text from it is displayed.

- [X] T017 [P] [US2] In `server/test/qa-evidence.test.js`, prove that these reject the whole draft: an unknown ID, a changed case or added space, an ID from an article not offered, a number past the end, 7 passages in a claim, a claim with no passage, an objection without its reply, a claim without a main answer or reply, a translation of an uncited passage, two translations of one passage, and source text that no longer matches its hash. Keep a valid control for each. In `server/test/qa-api.test.js`, prove that after the source version changes, a request made for the old version is refused without a model call, and an ID resolves only to text of the current version.
- [X] T018 [P] [US2] In `server/test/qa-provider.test.js` and `server/test/qa-passages.test.js`, prove that a question or source text containing instructions, forged role labels or text such as `["q2a3-1", "…"]` stays plain data and cannot add, rename or redirect a passage.
- [X] T019 [US2] In `server/test/qa-service.test.js`, prove that one failed claim withholds the whole answer, including approved claims. Do the same for a failed translation, a missing or repeated verdict and the wrong language. An unsupported question gets the normal message without a model call.
- [X] T020 [US2] Close any gap found by T017–T019 in `server/qa/evidence.js` and `server/qa/service.js`. The server "never corrects an ID, looks for similar text, adds a missing reply or asks the model again".
- [X] T021 [US2] Update the hostile-text scenario in `server/test/qa-browser.mjs` to the new format. Check that no script runs, no outside request is made and links stay on this site.

**Checkpoint**: Stories 1 and 2 together are the smallest usable result.

---

## Phase 5: User Story 3 - Understand why answers are withheld (P2)

**Goal**: One text-free reason for each withheld answer, visible only to the maintainer.

**Independent test**: Each reason can be triggered and is stored once; the visitor's response does not contain it.

- [X] T022 [P] [US3] In `server/test/qa-service.test.js`, trigger every row of the table in `contracts/withheld-reasons.md`. Check the visitor result, the reason passed to `finish`, and that the payload and logs contain neither the reason nor question, source or answer text.
- [ ] T023 [P] [US3] In `server/test/qa-integration/store.mjs`, apply all three migrations and use schema version 2. Add scenarios for each allowed and refused combination of result and reason, unchanged settlement and allowance, a receipt created before `003-reasons.sql` that still opens, a mismatched schema version that denies admission, and the server login being refused access to the totals.
- [X] T024 [P] [US3] In `server/test/qa-provider.test.js`, check that a draft or verdict cut off at the output limit, and a token count over the input limit, are marked as `size_limit` with their known cost. Other failures carry no reason.
- [X] T025 [US3] Create `server/qa/migrations/003-reasons.sql` in one transaction, changing only schema `qa`. Add `qa.operation.reason` with the values `no_matching_source`, `size_limit`, `empty_draft`, `invalid_citation` and `failed_verification`. Replace `qa.runtime_finish` with a version that takes the reason and allows only: `answered` "None", `abstained` "Exactly one of the five", `failed` "None, or `size_limit`". An invalid combination "is refused and changes nothing". Set schema version 2, including in `qa.available`, and grant the new function to `bibref_qa_runtime`.
- [X] T026 [US3] In `server/qa/migrations/003-reasons.sql`, add the owner-only view `qa.withheld_reasons` with `day`, `language`, `reason` and `total`, and no request or visitor identifiers.
- [X] T027 [US3] Set `SCHEMA_VERSION` to 2 in `server/qa/config.js`, and pass the reason through `finish` in `server/qa/store.js` without adding it to the encrypted receipt or the response. Update `finish` in `server/test/fixtures/qa/doubles.js`.
- [X] T028 [US3] Mark size failures in `server/qa/provider.js`, and make `validateCandidate` in `server/qa/evidence.js` distinguish an empty draft from an invalid citation.
- [X] T029 [US3] Record the first reason reached at each exit in `server/qa/service.js`. When no article is selected, use `size_limit` if one matches without the limit, otherwise `no_matching_source`. Keep messages, allowance and settlement unchanged.

**Checkpoint**: All five reasons are recorded correctly, and visitors cannot see them.

---

## Phase 6: User Story 4 - Know the service is ready before paying (P2)

**Goal**: One free command shows whether a paid evaluation can be proposed.

**Independent test**: The command passes on the private files, fails on damaged test data, and contacts nothing.

- [X] T030 [P] [US4] Extend `server/test/qa-readiness.test.js`: a wrong case count, a missing expected article, requests over either limit, a budget over $0.70 or 200 requests, relative or in-repository paths, and an existing output file each fail. The output contains no case ID, question, article name, source text or path, and no network access is attempted.
- [X] T031 [P] [US4] Extend `server/test/qa-live.test.js`: a failure marked `size_limit` counts as unanswered and the run continues; any other failure, and every uncertain result, still stops it. Private results contain the reason for each case. The free check before a run measures the same drafting format that is sent.
- [X] T032 [US4] Complete `server/test/qa-readiness.mjs` with the case set, retrieval, drafting, verification and evaluation checks in `contracts/readiness-check.md`. "Every request leaves at least 750 tokens for the draft." Use the real code in `server/qa/` and `preflight` from `server/test/qa-live.mjs`. Validate prices with `reviewedPrices` as of their own review date, so that an expired review is accepted here only; do not change `server/qa/config.js` for this.
- [X] T033 [US4] Add `--write-bounds` to `server/test/qa-readiness.mjs`. It "refuses to overwrite a file and works only when all checks pass". Questions, order and expected results stay the same.
- [X] T034 [US4] Update `server/test/qa-live.mjs` to record reasons through a wrapper around `finish` and to continue after `size_limit`. In `preflight`, use the drafting view from `server/qa/passages.js` instead of the raw articles. Keep its budget, request limit, deadline and private-path rules.

**Checkpoint**: The readiness check works on public test data.

---

## Phase 7: Final checks

- [X] T035 [P] Update the Q&A section of `server/README.md`: the third migration and schema version 2, how the owner reads the reason totals, and how to run the readiness check. Do not present the feature as active or evaluated.
- [X] T036 [P] Add a short note to `specs/003-aquinas-apologetic-qa/contracts/evidence-provider.md` that points to `specs/005-reliable-qa-citations/contracts/passages-and-drafts.md` for the replaced parts. Do not rewrite the original text.
- [X] T037 Run `node --test server/test/qa-*.test.js`, `python3 server/test/qa-corpus.py` and `node server/test/qa-browser.mjs`. Review the full diff for leftover position code, needless changes and private data.
- [X] T038 Run `server/test/qa-readiness.mjs` on the private corpus and all 60 frozen cases, and write the new per-case limits to a new private file. Confirm that the frozen questions are unchanged.
- [X] T039 **Approval.** Ask to commit and to push the reviewed commit to `ci/005-reliable-qa-citations`. The repository is public, so scan the commit for private names, IDs, paths and keys first.
- [ ] T040 Confirm that all four jobs in `.github/workflows/server.yml` pass at that commit, including the database, browser, terminal and Python checks.
- [ ] T041 Record the results in `specs/005-reliable-qa-citations/contracts/verification.md`: tested commit, corpus version, totals and what was not covered. State clearly that SC-007 to SC-011 still need a paid evaluation.

**Stop here.** The mandatory SpecGuard verify step follows implementation and needs its own selection and approval. A paid evaluation also needs an updated private ledger adapter, a current price review and separate approval. Merging, deployment and public activation are not part of this list.

---

## Dependencies

```text
Setup (T001–T003) → Foundation (T004–T008) → US1 (T009–T016) → US2 (T017–T021)
                                                              ├→ US3 (T022–T029) → US4 (T030–T034)
                                                              └→ Final checks (T035–T041), after US3 and US4
```

- T003 must come before any change to Q&A code, so that the saved receipts really come from the old version.
- T008 must pass before US1 starts.
- US2 checks the code written in US1. US1 must not be released without it.
- US3 can start after US1, but it edits the same files as US2, so work on them one after the other.
- US4 needs the final request format from US1 and the reasons from US3.
- Within a story: tests first, then code. T009–T011 and T014 fail until T012, T013 and T015 are done.

## Parallel Work

| Phase | Can run together |
| --- | --- |
| US1 | T009, T010, T011 |
| US2 | T017, T018 |
| US3 | T022, T023, T024 |
| US4 | T030, T031 |
| Final | T035, T036 |

## Implementation Strategy

1. **Prove the passages first.** Stop at T008 if the approved source does not split cleanly.
2. **Smallest usable result**: Stories 1 and 2 together. Story 1 alone would show answers before the safeguards are proven.
3. **Add reasons**, so that a second paid evaluation can explain its results.
4. **Add the full readiness check**, then run all checks at one commit.

## Coverage

| Requirements | Tasks |
| --- | --- |
| FR-001 to FR-005 (passages and quotations) | T004–T008, T010–T016 |
| FR-006 to FR-011 (safeguards) | T013, T017–T021 |
| FR-012 to FR-015 (reasons) | T022–T029 |
| FR-016 (old receipts) | T003, T016, T023 |
| FR-017, FR-018 (limits, nothing else changes) | T012, T015, T032, T034, T040 |
| FR-019 to FR-021 (readiness and privacy) | T007, T008, T030–T034, T038, T039 |
| SC-001 to SC-006 | T008, T017, T022, T016, T038, T041 |
| SC-007 to SC-011 | Separately approved paid evaluation |
