# Aquinas Q&A evaluation

Public inputs for testing the Q&A: 60 fixed questions and the source text of 181 articles.

| File | Content |
| --- | --- |
| `cases.json` | 20 questions in Hungarian and English, 10 objection traps and 10 unsupported questions, with token limits |
| `corpus.json` | The articles and the words used to find them |
| `bindings.json` | The article each question should find |
| `prices.json` | Reviewed model prices. A paid run needs a review from the last 24 hours |
| `adapter.mjs` | Creates a fresh database with a $0.70 limit and reports its totals |
| `rehearsal.mjs` | Runs everything with a fake model, at no cost |

**Test answers are unreviewed model output. They may misstate Aquinas.** Rehearsal answers are made up.

The `qa-evaluation` workflow runs on `ci/qa-evaluation`. The rehearsal has no provider key and makes no paid calls.
The paid job then waits for the maintainer's approval in the protected `qa-paid-evaluation` environment. **Every approval
spends money**, at most $0.70. It sends the questions and source excerpts to OpenAI, once per case without retries.
GitHub's "Re-run" is refused. Only the evaluation step can read the key; delete the key afterwards. Never put a key, password, personal data or local path in this folder.

## Source

*Summa Theologiae*, translated by the Fathers of the English Dominican Province (Laurence Shapcote, 1864–1947),
Benziger edition. The digital text is [ebook 17611](https://www.gutenberg.org/ebooks/17611), listed there as public
domain in the United States. In Hungary, protection for 70 years after the translator's death ended on 2017-12-31.
The maintainer approved publishing this text here on 2026-12-25. This is a considered judgment, not legal advice for
other countries or editions.
