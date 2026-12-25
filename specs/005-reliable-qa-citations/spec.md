# Feature Specification: Reliable Q&A Citations

**Feature Branch**: `005-reliable-qa-citations`

**Created**: 2026-12-24

**Status**: Draft

**Input**: User description: section "005. Reliable Q&A citations" of [docs/spec-prompts.md](../../docs/spec-prompts.md): "Make Aquinas Q&A answer supported questions reliably with exact, readable citations. This follows specs/003-aquinas-apologetic-qa and keeps its safety, privacy and budget rules."

## Background

In the paid evaluation of 2026-11-06, the service answered 10 of 20 supported English questions and 13 of 20 supported Hungarian questions. At least 18 in each language must pass human review. The right article was found every time, but 46 of 84 cited passages began or ended inside a word, and many drafts were rejected before verification.

The likely main cause is that the answering model had to supply exact character positions in the source. This is not proven, because rejected drafts were not kept and no reason was recorded. This feature therefore changes how passages are cited and makes the reason for each withheld answer visible to the maintainer.

Requirements in [feature 003](../003-aquinas-apologetic-qa/spec.md) continue to apply unless this document explicitly changes them.

## Clarifications

### Session 2026-12-24

- Q: When the service declines to answer an objection-trap question, should that count as handling the trap correctly? → A: Yes. Declining counts as correct, and answered and declined traps are reported separately.
- Q: If an answer contains several claims and one of them fails verification, should the service withhold the whole answer? → A: Yes. The whole answer is withheld and "failed verification" is recorded; a shortened answer is never shown.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Read an answer with exact, complete quotations (Priority: P1)

A visitor asks a supported question in Hungarian or English and receives an answer. Each quotation is a readable, complete passage from the approved source, showing the article, the part of the article it comes from and a link to it.

**Why this priority**: This is the purpose of the service, and the point where the last evaluation failed.

**Independent Test**: Use prepared model responses that select passages from a fixed test source. Check that each displayed quotation is a complete passage, matches the source exactly and carries the right article, section role and link.

**Acceptance Scenarios**:

1. **Given** a supported question, **When** the model selects valid passages and the claims pass verification, **Then** the visitor sees the answer with each selected passage quoted in full and in the exact source wording.
2. **Given** a displayed quotation, **When** the visitor inspects it, **Then** it shows the article, whether it is an objection, contrary statement, main answer or reply, and a working link to the article.
3. **Given** a citation with several passages from one section, **When** it is displayed, **Then** the passages appear in source order and any omitted text between them is marked.
4. **Given** a Hungarian question and an English source, **When** the answer is displayed, **Then** the original English passage is shown and any generated translation is labeled as generated.

---

### User Story 2 - Never see an unsupported or misattributed answer (Priority: P1)

A visitor can trust that better answer rates did not come from weaker checks. Unsupported questions are still declined, objections are never presented as Aquinas's own view, and hostile text cannot change the rules.

**Why this priority**: A wrong attribution is worse than no answer. More answers are only useful if every safeguard still holds.

**Independent Test**: Supply prepared drafts with unknown, altered, duplicated or misused passage references, and questions and sources containing instructions. Confirm that none of them produces a displayed answer that breaks a rule.

**Acceptance Scenarios**:

1. **Given** a draft that refers to a passage the server did not offer for this question, **When** it is checked, **Then** the whole draft is withheld and nothing is guessed or repaired.
2. **Given** a draft that relies on an objection without the matching reply, **When** it is checked, **Then** the answer is withheld.
3. **Given** a draft with one claim that fails verification, **When** the result is prepared, **Then** the whole answer is withheld, including the claims that passed, and the visitor sees the normal message.
4. **Given** a question or source passage containing instructions or text that looks like a passage reference, **When** it is processed, **Then** it is treated only as text and cannot add, rename or redirect a passage.
5. **Given** a question the approved source does not support, **When** it is asked, **Then** the visitor receives the normal message and no reference.

---

### User Story 3 - Understand why answers are withheld (Priority: P2)

The maintainer can see how many answers were withheld for each reason, without seeing what anyone asked or what the model wrote.

**Why this priority**: The last evaluation could not explain its rejected drafts. Without reasons, a second paid run could fail in the same unexplained way.

**Independent Test**: Trigger each reason with prepared inputs. Confirm that exactly one correct category is recorded, the visitor sees the message defined in FR-015, and no question, source or answer text appears in the record or logs.

**Acceptance Scenarios**:

1. **Given** an answer withheld for any of the five defined reasons, **When** the question finishes, **Then** exactly one category is recorded for it.
2. **Given** withheld answers with different reasons, **When** visitors read the result, **Then** they see the normal message for their language, or the existing failure message in the two size cases named in FR-015, and no internal category.
3. **Given** recorded reasons, **When** the maintainer reviews them, **Then** the number for each category is available and contains no question, source or answer text.

---

### User Story 4 - Know the service is ready before paying (Priority: P2)

The maintainer can confirm, without any paid call, that the known citation problem is fixed and the full evaluation fits its limits. Only then do they decide whether to approve a second paid evaluation.

**Why this priority**: A paid run is limited and needs separate approval, so avoidable failures must be found first.

**Independent Test**: Run the free checks over the approved source and all frozen evaluation questions. Confirm that they report a clear pass or fail and contact no paid service.

**Acceptance Scenarios**:

1. **Given** the frozen evaluation questions, **When** the free checks run, **Then** they report whether every supported and trap question finds its expected article and whether every question fits the limits.
2. **Given** the approved source, **When** the free checks run, **Then** they report any generated passage that is incomplete or does not match the source exactly.
3. **Given** any failed free check, **When** readiness is reported, **Then** the feature is reported as not ready for a paid evaluation.
4. **Given** that all free checks pass, **When** no separate approval exists, **Then** no paid evaluation starts.

### Edge Cases

- A section contains abbreviations, numbered references, quotation marks, ellipses or biblical citations that look like the end of a sentence.
- A section is a single short sentence, or one sentence is very long.
- The same wording occurs more than once in a section or in several articles; each occurrence remains a distinct passage.
- A passage makes sense only with the text before it, for example "On the contrary" or "This is clear from the second point".
- The source contains accented letters or characters outside the basic alphabet; quotations still match exactly.
- A draft repeats a passage, lists passages out of order, combines passages from different sections or cites none.
- A draft includes its own quotation wording, position or source hash alongside a passage reference.
- A reference was valid for another question, or for an earlier version of the source.
- The expected article matches the question but does not fit within the limits.
- The model returns a draft that is cut off because it reached the output limit.
- More than one reason applies to the same withheld answer.
- A visitor reopens an answer that was saved before this change.

## Requirements *(mandatory)*

### Functional Requirements

**Passages and quotations**

- **FR-001**: The server MUST divide the approved source sections into identified passages. A passage MUST belong to exactly one section and MUST consist of one or more complete sentences, or the complete section where it has no reliable sentence boundary.
- **FR-002**: Together, the passages of a section MUST cover all of its text in order, without overlaps or lost wording. The same source version MUST always produce the same passages.
- **FR-003**: The answering model MUST cite evidence only by selecting identified passages offered for the current question. It MUST NOT be asked for, or be able to influence the result with, character positions, source hashes or quotation text.
- **FR-004**: Every displayed quotation MUST be produced by the server from the approved source and MUST match one or more complete passages exactly. Omitted text between quoted passages MUST be marked.
- **FR-005**: Every displayed quotation MUST show its article, section role and a link to the article. The server, not the model, MUST supply this information.

**Safeguards**

- **FR-006**: The server MUST withhold the whole draft when any passage reference is unknown, malformed, not offered for the current question or tied to a different source version. It MUST NOT repair a reference or substitute a similar passage.
- **FR-007**: An objection MUST NOT be presented as Aquinas's own view. An answer that cites an objection MUST also cite the reply that addresses it, and each claim MUST rest on a main answer or a reply.
- **FR-008**: Every claim and generated translation MUST pass verification against the selected passages in their article context before anything is displayed. If any item fails, the whole answer MUST be withheld; a shortened answer MUST NOT be shown.
- **FR-009**: Unsupported questions MUST be declined with the normal message in the selected language. General model knowledge MUST NOT replace missing source evidence.
- **FR-010**: Generated translations MUST be labeled as generated and shown with the original passage.
- **FR-011**: Question text, source text and model output MUST be treated as data. They MUST NOT act as instructions, or create, rename or redirect a passage reference.

**Reasons for withheld answers**

- **FR-012**: For every withheld answer in the scope of the table below, the system MUST record exactly one category. When several could apply, it MUST record the first one reached while processing the question.

  | Category | Meaning |
  | --- | --- |
  | No matching source | No approved article matches the question |
  | Size limit | A matching article, the draft or its verification does not fit within an existing limit, or the draft or verification reply was cut off at the output limit |
  | Empty draft | The model returned a usable draft with no claims |
  | Invalid citation | The draft failed the server's checks of references, section roles or draft structure |
  | Failed verification | Verification finished but did not approve every claim and translation |

- **FR-013**: Technical failures, such as an unavailable provider or an unknown outcome, MUST keep their existing separate handling and MUST NOT be counted under one of the five categories. The size cases listed in FR-012 are not technical failures for this purpose.
- **FR-014**: A recorded reason MUST NOT contain question, source or answer text, passage references or article names. The same applies to logs. Reasons MUST NOT extend how long any visitor-linked data is kept.
- **FR-015**: The maintainer MUST be able to obtain the number of withheld answers for each category. Visitors MUST NOT receive the category and MUST continue to see the normal message, with one exception: when a model reply is cut off at the output limit, or the provider counts a request as too large, they keep seeing the existing failure message, and the question does not use up a daily answer.

**Compatibility and limits**

- **FR-016**: Existing visitor-facing receipts MUST keep working: answers saved before the change remain readable until their normal expiry, and new answers can be recovered in the same way.
- **FR-017**: The existing limits MUST remain unchanged: per question, $0.70 and 200 requests per evaluation, and $10 per month. The feature MUST NOT add a paid call or an automatic retry to a question.
- **FR-018**: The model, approved source text, daily visitor allowance and acceptance criteria MUST remain unchanged. Q&A MUST remain disabled for the public, and the terminal and other existing tools MUST keep working.

**Readiness**

- **FR-019**: Free checks MUST cover all frozen evaluation questions and every passage of the approved source, and MUST report a clear pass or fail without contacting a paid service.
- **FR-020**: A paid evaluation MUST NOT start without separate explicit approval, even when all free checks pass.
- **FR-021**: Credentials, financial account details, personal data and local storage paths MUST NOT be added to the public repository, its workflow logs or its artifacts. The evaluation questions, the source text and test answers MAY be published. Unreviewed answers MUST be labeled as such. *(Amended by the maintainer on 2026-12-25; the first version kept questions and answers private.)*

### Key Entities

- **Passage**: A complete, identified part of one section of an approved article. It has a fixed place in that section, exact wording and a source version.
- **Passage reference**: The identifier the model uses to select a passage. It is valid only for passages offered for the current question.
- **Citation**: One or more selected passages from a section, shown with article, section role, link and any labeled generated translation.
- **Withheld-answer reason**: One of five categories recorded for a declined question, without any text from the question, source or answer.
- **Receipt**: The existing private, expiring copy of a result that lets the same visitor reopen it.
- **Frozen evaluation set**: The unchanged set of 60 cases: 20 supported questions in each language, 10 objection traps and 10 unsupported questions.

## Success Criteria *(mandatory)*

### Measurable Outcomes

**Before any paid call**

- **SC-001**: All 50 supported and trap cases in the frozen evaluation set find their expected article, and all 60 cases fit the existing limits. For verification, each case leaves room for a draft of at least 750 tokens; the largest draft in November needed 541. A longer draft that does not fit is withheld as "size limit".
- **SC-002**: 100% of the passages generated from the approved source are complete and match the source exactly. None begins or ends inside a word, and no source wording is lost.
- **SC-003**: 100% of the tested hostile or invalid passage references are rejected, with no quotation displayed from them. The tests cover at least unknown, altered, malformed and out-of-range references, references from another article or source version, misuse of objections and translations, and reference-like text inside questions and sources.
- **SC-004**: In checks that trigger each of the five reasons, the correct single category is recorded every time, and no question, source or answer text appears in records or logs.
- **SC-005**: Every tested receipt saved before the change opens with the same answer and quotations as before.
- **SC-006**: The work up to this point makes zero paid calls.

**In a separately approved paid evaluation**

- **SC-007**: At least 18 of 20 supported questions pass human review in Hungarian, and at least 18 of 20 in English.
- **SC-008**: All 10 objection traps are handled correctly: each is either answered without presenting an objection as Aquinas's own view, or declined. The numbers answered and declined are reported separately.
- **SC-009**: All 10 unsupported questions are declined.
- **SC-010**: No reference is fabricated, and 100% of displayed quotations are complete passages that match the source exactly.
- **SC-011**: The evaluation stays within $0.70 and 200 requests, and every withheld answer has a recorded reason.

## Assumptions

- "Declined" for an unsupported question means the normal message with no claims. This is stricter than feature 003, which also allowed a clearly limited partial answer.
- Complete sentences are the smallest quotable unit. Longer quotations are accepted as the price of readable ones, provided the existing limits still hold.
- In an evaluation, a reply cut off at the output limit or a request counted as too large is an unanswered case, and the run continues. Any other failure or unknown outcome still stops the run. The acceptance criteria do not change.
- Recorded reasons follow the retention rules for existing text-free operation records. They are for the maintainer only; no new page is needed.
- The free checks can show that citations are exact and that questions fit the limits. They cannot show answer quality; only the paid evaluation with human review can.
- The feature builds on the Q&A work of feature 003 and the shared storage of feature 004. The approved source and frozen evaluation set are used unchanged for the free checks. Since 2026-12-25 they are published in `server/test/qa-evaluation/`.

## Out of Scope

- Changing the model, source collection or acceptance criteria.
- Opening Q&A to the public, deployment and changes to the production database.
- Redesigning the Q&A page.
- Showing only the verified part of an answer when another claim fails.
- Running the paid evaluation, which needs its own approval.
