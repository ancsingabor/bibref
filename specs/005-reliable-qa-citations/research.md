# Research: Reliable Q&A Citations

Measurements were made offline on 2026-12-24 with a prototype, the approved private corpus and the 60 frozen cases. No provider was contacted. Only totals are recorded here. Token counts use the local tokenizer plus the existing 128-token allowance per stage, so the provider's own count may differ slightly.

## 1. What went wrong in November

- 50 cases reached the model: 27 were answered and 23 were withheld. Only 28 reached verification, so 22 of the 23 were rejected before it.
- Those 22 were empty drafts, invalid citations or drafts too large to verify. The records cannot say which.
- Size can explain few of them: only one withheld case had less than 800 tokens of room for its draft.

**Conclusion**: Removing model-written positions and hashes addresses the likely main cause. Recording reasons is needed to confirm it.

## 2. Where passages are created

**Decision**: Split the text in the server with a fixed rule. Do not store passages in the corpus file.

**Rationale**: The approved file, its version and its approval stay valid. The same text and rule always give the same passages.

**Alternatives considered**:
- *Store passages in the corpus file*: changes its version and needs a new approval; changing the corpus is out of scope.
- *Built-in language segmentation*: results can change with the Node.js version, and it does not know this edition's abbreviations.

## 3. How text is split

**Decision**: End a passage at `.`, `?` or `!` (with closing quotes, brackets or italics marks), followed by white space and a capital letter. Do not split inside open brackets or quotes, or after known abbreviations, single letters and Roman numerals. Join a passage under 60 characters to its neighbor. When unsure, do not split.

**Rationale**: A missed split only makes a quotation longer. A wrong split makes it incomplete.

| Measure | Result |
| --- | --- |
| Sections with lost or changed text | 0 of 1,516 |
| Passages | 4,957 |
| Length in characters | median 136, 95% up to 313, longest 642 |
| Passages per article | median 26, most 79 |
| Unusual endings | 2, both complete sections ending in a source reference |
| Wrong splits found in a targeted review | 2, after "i.e." and "viz." |

The final rule must cover both abbreviations, including after dashes and quotes, and be checked again over the whole corpus.

**Alternatives considered**: Whole sections are simple, but too long to be useful quotations. Fixed-length pieces cut sentences.

## 4. Passage IDs

**Decision**: Use the article's question and article number plus a running number, such as `q2a3-14`. Offer each passage as `[id, text]`.

**Rationale**: An ID from another article never matches. IDs live only within one request, whose source version is already fixed; receipts store the resolved text. Short forms are unique for all 181 articles.

| Format | Median input tokens | Change in the worst case |
| --- | --- | --- |
| Current (positions and hashes) | 2,475 | – |
| Full article ID, `ST.I.q2.a3-14` | 2,288 | +132 |
| **Short ID, `q2a3-14`** | **2,239** | **+36** |
| Letter and number, `A14` | 2,132 | −156 |

`A14` is cheaper, but would be valid for a different article in another question.

**Alternative considered**: Listing the allowed IDs in the response format would prevent unknown IDs. It costs extra tokens and makes a new format for each question, which may add a delay at the provider. The server must check IDs anyway.

## 5. What the model returns

**Decision**: `claims[]` with text, kind and one to six passage IDs; `translations[]` with a passage ID and text; and `partial`. The server assigns claim and citation IDs.

**Rationale**: This removes article, edition, section, hash, position, citation and claim IDs from the model's output. Each was a possible reason for rejection.

Repeated or unordered IDs are put into source order without rejection. This changes no evidence. Unknown IDs always reject the draft.

## 6. Fitting verification

**Decision**: Send the complete cited articles once, with IDs only on cited passages. Do not send the quotations again.

**Rationale**: The current request sends quotations twice. With IDs on every passage, one two-article case would leave 462 tokens for its draft, less than the largest November draft (541). With IDs only on cited passages, the tightest case leaves 991.

| Measure (50 cases that reach the model) | Result |
| --- | --- |
| Expected article found | 50 |
| Largest generation input | 4,581 of 7,000 |
| Room left for the draft in verification | 991 and 1,297 in two cases; at least 2,049 in the others |
| Maximum reserved evaluation cost | about $0.62 of $0.70 |

**Alternatives considered**:
- *Reserve verification space when choosing articles*: dropped the expected article in one case.
- *Send only the cited sections*: weakens the check of an objection in its context.
- *Raise the limits*: out of scope.

## 7. Storing reasons

**Decision**: Add a `reason` column to `qa.operation`, set by the function that finishes a question. The database accepts only valid combinations of result and reason. An owner-only view counts reasons by day and language.

**Rationale**: The operation record already exists, contains no text and is updated in the same transaction. The server's own login cannot read the totals.

The schema version becomes 2, so a new server cannot start Q&A on an old schema and lose a paid result.

**Alternatives considered**: Logs can be lost and are harder to count. A separate counter table could disagree with the operations. Putting the reason in the receipt would show it to visitors.

## 8. Drafts cut off at the output limit

**Decision**: For a cut-off reply, or a request the provider counts as too large, keep the visitor's existing failure message and unchanged daily allowance, and record "size limit". The evaluation runner counts the case as unanswered and continues.

**Rationale**: The cost is known and nothing is uncertain. Today, one such draft would end the whole paid evaluation.

## 9. Free readiness check

**Decision**: One local command reads the private corpus and cases, prints totals, and exits with an error if anything fails.

**Rationale**: Private cases must not reach GitHub, so CI runs the same code on public test data. The command imports the real splitting, retrieval and request code, not a copy.
