# Verification summary: Reliable Q&A citations

- The maintainer agreed to the acceptance plan on 2026-12-24, before implementation. The plan and
  its evidence are kept outside this repository.
- It covers FR-001 to FR-021 and SC-001 to SC-006 in seven items: passages, quotations, safeguards,
  reasons and privacy, old receipts and other tools, readiness and limits, and release content.
- Disclosed gaps: answer quality (SC-007 to SC-011) needs a separately approved paid evaluation. The
  migration has not been applied to the shared database.
- In an evaluation, a `size_limit` failure is an unanswered case and the run continues. Any other
  failure or unknown outcome stops it.
- Stopping rule: one final attempt after separate approval, then one assessment. Every outcome
  stops, without repair or repetition.

## Development results, 2026-12-24

These runs are not acceptance evidence; the final attempt needs separate approval.

At commit `f43c136`, all four `server` jobs passed on GitHub Actions: 272 server tests, 24 database
scenarios plus the schema upgrade check, 15 Q&A browser scenarios, and the existing terminal, Python,
storage and local start checks. The separate `build` workflow is not part of this plan. Its Windows job
failed, and that workflow also failed on the slice 004 branch. This slice changes no native code.

The readiness check passed locally on the approved private source (181 articles) and the unchanged
frozen cases:

| Check | Result |
| --- | --- |
| Passages | 4,956; none incomplete |
| Sections | 1,516; none changed |
| Expected articles | 50 of 50 found |
| Largest drafting request | 4,619 of 7,000 tokens |
| Least room for a draft in verification | 971 tokens; 750 needed |
| Evaluation limits | $0.6169 reserved, 200 requests |

These final figures replace the prototype figures in [research.md](../research.md).

Not covered: real model output, the provider's own token count, and the shared database. SC-007 to
SC-011 still need a separately approved paid evaluation. No paid call was made.
