# Contract: Withheld-Answer Reasons

## When each reason is recorded

| Point in processing | Result for the visitor | Reason |
| --- | --- | --- |
| No article matches | Normal message | `no_matching_source` |
| An article matches, but none fits the drafting limit | Normal message | `size_limit` |
| The provider's token count for either request is over its limit | Existing failure message | `size_limit` |
| Either reply is cut off at the output limit | Existing failure message | `size_limit` |
| Draft has no claims | Normal message | `empty_draft` |
| Draft fails a server check | Normal message | `invalid_citation` |
| Verification request does not fit | Normal message | `size_limit` |
| Verification does not approve everything | Normal message | `failed_verification` |
| Refusal, invalid reply or other known provider failure | Existing failure message | None |
| Unknown provider outcome | Existing pending message | None |

Messages, daily allowance and cost settlement stay as they are today.

## Database function

`qa.runtime_finish` gains a final `reason` argument and replaces the old version. It stores result, reason, receipt and settlement in one transaction. It returns nothing and changes nothing when the combination is not allowed by the [data model](../data-model.md#withheld-answer-reason).

Migration `003-reasons.sql`:
- runs after `001-qa.sql` and `002-runtime.sql`, in one transaction;
- changes only the `qa` schema and keeps existing rows and receipts;
- sets the schema version to 2, so mismatched server and schema versions keep Q&A disabled;
- gives the server's login the new function, and nobody but the owner the totals view.

## Privacy

- The API, receipt and page never contain a reason.
- Reasons are not logged.
- A record contains only the fixed value: no question, answer, source text, article name or passage ID.

## Reading the totals

The maintainer queries `qa.withheld_reasons` as the schema owner. During an evaluation, the runner also writes the reason for each case to its private evidence.
