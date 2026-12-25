# Roadmap and Spec Kit prompts

Agreed with the maintainer on 2026-12-23. Aquinas Q&A becomes the main flow, the
bibref research tools become secondary, and Supabase PostgreSQL replaces Redis.
Run the slices one at a time. A prompt here authorizes no deployment, production
database change or paid call. See [spec-kit.md](spec-kit.md) for the workflow.

## Order

| Slice | Result | Depends on |
|---|---|---|
| 0. Constitution | Rules match the new direction | – |
| 004 Supabase storage | Terminal works again, security update live | 0 |
| 005 Q&A citations | Reliable citations, ready for a second paid run | – |
| 006 Q&A main flow | Q&A at `/`, bibref on its own page | 004, 005 |
| 007 UI refresh | Consistent, nicer look | 006 |
| 008 Q&A activation | Q&A open to visitors | 004, 005; best after 007 |
| 009 Upstream sync | Repeatable update routine, first 42 commits in | Any time after 004 |

**Branches.** 004 starts from `feat/server-web-vercel`, so deploying it can't include PR #10. 005 continues on PR #10's branch. After 005 the maintainer decides whether to merge PR #10, still disabled. 006 to 008 build on that.

**Folder numbers are fixed in the prompts.** PR #10's `003` folder is not on the base branch, so Spec Kit would otherwise reuse number 003.

## Prompts

In Codex, paste a prompt as written.

### 0. Constitution

```text
$speckit-constitution Amend the constitution to version 2.0.0 for the maintainer's direction of 2026-12-23.

- Purpose: the hosted product is primarily a source-grounded Aquinas apologetic Q&A in Hungarian and English. The bibref terminal, Python workspace and book examples are a secondary research tool that must keep working.
- Storage: Supabase PostgreSQL is the only shared data store. Replace the Redis rules with equivalent ones: isolated test databases, no destructive action on shared data, no access to other applications' schemas in the shared Supabase project, and no automatic paid upgrade.
- Credentials: native subprocesses must receive no database, cookie, provider or Vercel credentials. Browsers must never receive database credentials.
- Upstream: master mirrors kovzol/bibref unchanged. Upstream updates enter through a reviewed branch and are adapted to our needs. No upstream merge of our work is planned.
- Keep every other principle, including bounded resources, ownership checks, no blind replay, private logs, SpecGuard verification and explicit approval for deployment and paid calls.

Describe which constraints are redefined, extended or clarified. List documents that still contradict the new rules, but do not change application code.
```

### 004. Supabase storage

```text
$speckit-specify SPECIFY_FEATURE_DIRECTORY=specs/004-supabase-storage

Move all shared storage of the hosted bibref server from Redis to Supabase PostgreSQL, and restore the public site.

Why: the Redis database behind the live site no longer exists, so the page loads but every API request fails. The maintainer wants one storage service for the whole product.

Users must be able to do everything they could before: start, resume and delete terminal sessions, run and cancel commands, use the Python workspace where it is enabled, and see shared usage.

Requirements:
- Preserve current behavior and limits for ownership, revisions, request receipts, clipboards, history, cancellation, interrupted-command recovery, expiry, concurrency, rate limits, storage limits, the daily execution allowance and approximate active browsers.
- Limits must hold under simultaneous requests from several server instances. Preview and production keep separate sessions but share global limits.
- Expired data must be neither readable nor counted, and must be cleaned up without manual work.
- Use the maintainer's existing shared Supabase project with schemas belonging only to bibref. The server login can reach nothing belonging to other applications, and bibref data is not reachable through Supabase's public API.
- Applying or undoing our database changes must not touch other applications' data or migration history.
- If the database is unavailable, users get a clear temporary error and no command runs without an admission record. Never retry a command whose outcome is uncertain.
- Remove Redis from the server, local setup, tests, CI and current documentation. Keep historical specs unchanged.
- Local and CI tests use a disposable PostgreSQL, never the shared project.

Success: the existing server, Python and browser checks pass without Redis; concurrency tests with two server instances never exceed a limit; a saved session survives a server restart; and the deployed site passes a real lookup and session restore.

Out of scope: recovering old Redis sessions, user accounts, Aquinas Q&A changes, UI changes and capacity increases. Creating schemas in the shared project and deploying each need the maintainer's explicit approval.
```

### 005. Reliable Q&A citations

```text
$speckit-specify SPECIFY_FEATURE_DIRECTORY=specs/005-reliable-qa-citations

Make Aquinas Q&A answer supported questions reliably with exact, readable citations. This follows specs/003-aquinas-apologetic-qa and keeps its safety, privacy and budget rules.

Why: in the November evaluation only 10 of 20 supported English and 13 of 20 supported Hungarian questions were answered; 18 correct in each language are required. The right article was found every time, but many cited passages began or ended in the middle of a word, and many drafts were rejected before verification.

Requirements:
- The answering model selects from passages identified by the server. It never supplies character positions, source hashes or quotation text itself.
- Every displayed quotation is an exact, complete passage of the approved source, with article, section role and link.
- Keep existing safeguards: objections are never presented as Aquinas's own view, unsupported questions are declined, every claim is verified, generated translations are labeled, and source or question text cannot act as instructions.
- For every withheld answer, record one reason category without question, source or answer text. Categories distinguish no matching source, empty draft, invalid citation, size limit and failed verification. Visitors still see the normal message.
- Existing visitor-facing receipts keep working.
- Stay within the existing limits per question, per evaluation ($0.70, 200 requests) and per month ($10).

Success before any paid call: all frozen evaluation questions still find their expected article and fit the limits; every generated passage is complete and matches the source exactly; and hostile or invalid passage references are rejected.
Success in a separately approved evaluation: at least 18 of 20 supported questions pass human review in each language, all objection traps are handled correctly, all unsupported questions are declined, and no reference is fabricated.

Out of scope: changing the model, corpus or acceptance criteria, public activation and UI redesign. Do not make paid calls. Do not put private evaluation questions, answers or paths in the public repository.
```

### 006. Q&A as the main flow

```text
$speckit-specify SPECIFY_FEATURE_DIRECTORY=specs/006-qa-main-flow

Make Aquinas Q&A the main entry of the site and move the bibref research tools to a separate page.

Why: the product is now primarily an apologetic Q&A. The research terminal remains valuable but is secondary.

Requirements:
- The main address opens Q&A directly, in Hungarian or English. The visitor can switch language, and the choice is remembered on that device.
- The terminal, Python workspace, book examples and shared usage live together on one separate page, linked from Q&A as a research tool. That page links back.
- Existing terminal sessions, saved drafts and old links keep working.
- When Q&A is disabled, busy, out of budget or past the visitor's daily limit, the main page explains this in the selected language and still offers the research tools. It must never look broken or accept a question it cannot process.
- Each part works when the other is unavailable. Limits, cookies and stored data stay separate.
- Before the first question, visitors can see what sources are used, that answers may contain errors, that questions go to OpenAI, and the daily limit.

Success: a first-time visitor can ask a question from the main address without instructions; every existing terminal, Python and book-example check passes at the new location; and both parts pass failure-isolation tests.

Out of scope: visual redesign (slice 007), changes to answers or bibref commands, accounts and saved question history. Merging this slice does not authorize deployment or Q&A activation.
```

### 007. UI refresh

```text
$speckit-specify SPECIFY_FEATURE_DIRECTORY=specs/007-ui-refresh

Give the site a small, consistent visual refresh centered on reading and trusting Aquinas Q&A answers.

Why: the Q&A page is plain and the research page looks like a separate product.

Requirements:
- Q&A puts the question first, then a readable answer with citations next to the claims they support.
- Visitors can clearly tell apart the answer, exact quotations, generated translations, objections and Aquinas's own replies, without relying on color alone.
- Opening a citation shows the quoted passage in its article and an easy way back to the answer.
- Provide a few example questions in each language that the source collection covers.
- Loading, declined, limit, unavailable and recovered-after-refresh states are clear and calm.
- The research page shares the header, typography and colors, while terminal behavior and keyboard use stay unchanged.
- Works on phones and desktops, in light and dark mode, with keyboard and screen reader, and meets WCAG 2.2 AA contrast.
- Hungarian and English are equally complete.
- No new trackers or third-party assets, and no noticeable slowdown.

Success: the main tasks work at phone and desktop sizes in both languages; automated accessibility checks report no serious issues; and the maintainer approves screenshots of every main state before merge.

Out of scope: new features, a new frontend framework, changes to answer content and a redesign of the terminal itself.
```

### 008. Q&A activation

```text
$speckit-specify SPECIFY_FEATURE_DIRECTORY=specs/008-qa-activation

Prepare Aquinas Q&A for safe public use and define the maintainer's go-live decision. This completes the open operational work of specs/003-aquinas-apologetic-qa (T036 and T037).

Why: Q&A is built but disabled. Opening it involves source rights, privacy, real spending and reliable accounting.

Requirements:
- Activation is impossible until an approved evaluation has met the unchanged acceptance criteria.
- Record a decision on publicly serving the selected English translation. The November approval covered private evaluation only.
- Budget, daily limits and answer receipts use bibref's own schema in the shared Supabase project, with a login separate from terminal storage.
- Spending can never exceed $10 a month, including during failures, simultaneous requests or a database restore. A restore must leave Q&A disabled until accounts are reconciled.
- Price information needs a review process that does not silently extend itself. Decide how to handle the current 24-hour validity, which would otherwise close Q&A every day.
- Only the official address can start paid requests. Visitor network limits work correctly behind Vercel.
- The maintainer can turn Q&A off quickly without affecting the research tools, and can see spending, answer counts and withheld-answer categories without seeing questions.
- Privacy information states what is sent to OpenAI, how long data may be kept and what is stored here.

Success: every activation item has recorded evidence; a rehearsal proves turn-off, budget stop and restore protection without paid calls; and the maintainer makes an explicit go-live decision.

Out of scope: raising the budget, accounts, payments and new sources. Paid calls, production database changes and go-live each need separate approval.
```

### 009. Upstream sync

```text
$speckit-specify SPECIFY_FEATURE_DIRECTORY=specs/009-upstream-sync

Establish a repeatable way to bring kovzol/bibref updates into our product, and use it for the updates waiting now.

Why: master mirrors upstream, while our product lives on its own branch and is falling behind. We want the improvements without losing our changes.

Requirements:
- master stays an exact mirror of upstream and never contains our changes.
- Each update arrives as one reviewed pull request that lists what changed upstream, what we take, what we adapt, what we leave out and why.
- Changes affecting search results, statements, book data or module inputs are identified, because they can make saved sessions incompatible or change the book examples.
- Preserve the standard CLI, Qt and WASM builds and our optional hosted mode.
- Nothing is sent to the upstream project.
- The process is documented briefly enough to repeat, and an update can be undone as one unit.

Success: master equals upstream; the first update is merged with the hosted checks passing; known upstream build problems are recorded separately from ours; and a second person could repeat the process from the document alone.

Out of scope: automatic merging, scheduled updates, contributing back, renaming branches and deployment.
```
