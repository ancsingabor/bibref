# Contract: Readiness Check

```text
node server/test/qa-readiness.mjs --corpus <file> --cases <file> --bindings <file> --prices <file> [--write-bounds <new file>]
```

- All paths must be absolute. The `--write-bounds` file must be outside the repository.
- `--bindings` gives the expected article for each case. `--prices` supplies prices and token allowances; prices are validated as of their own review date, so an expired review is acceptable here, because nothing is bought. A paid run still needs a current review.
- The command needs no provider key or database and makes no network request.

## Checks

| Check | Passes when |
| --- | --- |
| Corpus | The file matches its recorded version and is approved |
| Case set | 60 cases: 20 supported pairs, 10 traps, 10 unsupported |
| Passages complete | Every passage follows the splitting rule and does not begin or end inside a word |
| Passages exact | Every section can be rebuilt from its passages without change |
| Passage IDs | Every ID is unique in the corpus |
| Retrieval | Every supported and trap case finds its expected article |
| Drafting limit | Every request, in the format that is sent, fits 7,000 tokens |
| Verification limit | Every request leaves at least 750 tokens for the draft |
| Evaluation limits | At most $0.70 reserved and 200 requests |

750 tokens is the largest November draft (541) plus a margin. The room is measured with twelve cited passages spread over the articles. It is a readiness threshold; the server still checks the real size of every request.

## Output

One line per check with `pass` or `fail` and totals. No case IDs, questions, article names, source text or paths. The exit code is 0 only if every check passes.

`--write-bounds` writes the cases with new per-case limits to a new private file. It refuses to overwrite a file and works only when all checks pass. Questions, order and expected results stay the same.

Passing means that a paid evaluation can be proposed. It does not approve one.
