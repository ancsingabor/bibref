# Data Model: Reliable Q&A Citations

This extends the [feature 003 data model](../003-aquinas-apologetic-qa/data-model.md). Anything not listed stays the same.

## Passage (derived, not stored)

| Field | Meaning |
| --- | --- |
| `id` | Short article ID and running number, for example `q2a3-14` |
| `articleId`, `sectionId` | The one section it belongs to |
| `start`, `end` | Position in the section, in Unicode code points; server use only |
| `text` | Exact source text, without white space at the ends |

Rules:
- Numbering starts at 1 in each article and follows source order.
- The passages of a section cover all of its text. White space between passages belongs to no quotation, except inside joined passages.
- The section's recorded hash must match before its passages are used.
- Two articles with the same short ID in one request make the request invalid.

## Draft (from the model, never stored)

| Field | Limit |
| --- | --- |
| `claims[]`: `text`, `kind`, `passages[]` | Up to 6 claims; 1–6 passages each |
| `translations[]`: `passage`, `text` | Up to 3; only for a cited passage; one per passage |
| `partial` | true or false |

## Citation (existing receipt format)

The server creates one citation for each distinct set of passages that a claim takes from one section. Claims with the same set share it. The limit of 12 citations stays.

`spans[]` keeps `start`, `end` and `text`. Passages next to each other form one span with the original white space. The page already marks gaps between spans.

If a citation contains translated passages, their translations are joined in source order. ` […] ` marks any part that was not translated.

## Withheld-answer reason

New column `qa.operation.reason`, empty for other results.

| Value | Spec category |
| --- | --- |
| `no_matching_source` | No matching source |
| `size_limit` | Size limit |
| `empty_draft` | Empty draft |
| `invalid_citation` | Invalid citation |
| `failed_verification` | Failed verification |

| Result | Allowed reason |
| --- | --- |
| `answered` | None |
| `abstained` | Exactly one of the five |
| `failed` | None, or `size_limit` |
| `uncertain` or unfinished | None |

An invalid combination is refused and changes nothing. The reason stays with the text-free operation record. Existing cleanup still removes the visitor link within 48 hours of the start of the day.

## Reason totals

Owner-only view `qa.withheld_reasons`: `day`, `language`, `reason`, `total`. It contains no request or visitor identifiers. The server's login cannot read it.

## Receipt

The format and encryption are unchanged. Old receipts need no conversion. A receipt never contains a reason or passage ID.
