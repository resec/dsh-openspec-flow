## Why

The scheduled prompt in `docs/pr-review.md` listed only `prepared`, `reviewed`, `archive-pending` and `review-failed`. `scripts/pr-review-land.mjs` records seven open phases: `OPEN_PHASES` also contains `archive-failed`, `archived` and `push-pending`. The preflight also filtered out a `pushed` landing, so a run interrupted before its cleanup left that landing invisible to every later run. The `archive-pending` bullet ran archive, push and finish in one run, so an interruption after any of them left the landing in a phase the prompt had no instruction for; every later run only reported `already landing in phase X`.

The `pr-review-pipeline` spec already requires the next scheduled run to resume from the recorded landing phase and at most one phase per run, so only the documented prompt and the preflight that feeds it were incomplete.

## What Changes

- Give every open phase its own landing-phase bullet with the entry condition, the action, and `then stop`: `prepared`, `reviewed`, `archive-pending`, `archive-failed`, `archived`, `push-pending` and `review-failed`.
- Keep `pushed` out of `OPEN_PHASES` and out of the bullet list: it is a cleanup, not a landing step. The preflight reports it as an unfinished landing and step 5's first paragraph finishes it without pushing again.
- Keep the archive, push and finish steps that `archive-pending` runs in one pass, and end that phase by stopping; the new `archive-failed`, `archived` and `push-pending` bullets cover a run that was interrupted part-way through those steps.
- Report the terminal failure phases from the preflight's `terminal` list and stop instead of restarting the landing: `tree-mismatch`, `failed` and `blocked` need a human decision.
- Export `OPEN_PHASES` from the script and assert in `test/pr-review-land.test.mjs` that the prompt names exactly those phases and that each phase instruction stops the run.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. The `pr-review-pipeline` spec already requires resuming from the recorded landing phase with one phase per run; this change sets `skip_specs: true` because only the prompt that implements that requirement, and the preflight it reads, were incomplete.

## Impact

- `docs/pr-review.md`: the scheduled prompt's landing step and the sentence that follows it.
- `scripts/pr-review-land.mjs`: `OPEN_PHASES` export only; no command, phase transition or gate changes.
- `scripts/pr-review-watch.mjs`: the preflight's `landings` list keeps a `pushed` entry, and a new `terminal` list reports `tree-mismatch`, `failed` and `blocked`.
- `test/pr-review-land.test.mjs`: the documentation test now derives the phase list from the script.
- `test/pr-review-watch.test.mjs`: the preflight test covers a `pushed` landing and the `terminal` list.
- No dependency, workflow, hook, coverage-baseline or `dist/` change.
