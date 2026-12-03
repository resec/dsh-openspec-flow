# Proposal

## Why

A head that was prepared and never reviewed was still reported as resumable. `filterCandidates` set `resume: true` for any recorded head whose SHA matched, without asking whether a review round existed for it. When the session stopped between `prepare` and the first `openspec_review action=start` (a timeout, a failed status call), the next poll re-emitted the head with `resume: true`; the documented prompt then reads the retry branch, finds no report and records `state --fail`. The head failed forever and only an operator `state --forget` cleared it.

## What Changes

- Classify a re-emitted head from the `pr` review record (`pr-review.json`): `resume` is true only when a recorded `pr` round reviewed the prepared head's tree.
- Keep re-emitting a prepared or failed head, and emit a head without a record for its first start instead of a resume.
- Document the prepared-without-record branch in the `docs/pr-review.md` session flow so the session starts the first round instead of recording a failure.
- Qualify the `Same-head idempotency and new-head rounds` requirement so the retry of an unpublished head names the condition under which it resumes.
- Cover the start, resume and new-head cases in `test/pr-review-watch.test.mjs`, with a documentation keyword assertion for the new branch.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

`pr-review-pipeline`: the `Same-head idempotency and new-head rounds` requirement gains the condition that decides the retry. A prepared or failed head whose recorded round reviewed its tree resumes; one with no round for its tree is re-emitted with `resume: false` so the session starts the first round. The `Unpublished head` scenario states that a round reviewed the tree, and a new `Prepared head without a round` scenario covers the first start.

## Impact

- `scripts/pr-review-watch.mjs`: the candidate classification and its review-record lookup.
- `docs/pr-review.md`: the session flow branch for a prepared head without a record.
- `test/pr-review-watch.test.mjs`: the prepared/failed assertions and the documentation assertion.
- `openspec/changes/fix-watch-prepared-start/specs/pr-review-pipeline/spec.md`: the MODIFIED requirement above.
- No dependency, `dist/`, workflow, hook, coverage-baseline or `pr-review-land.mjs` change.
