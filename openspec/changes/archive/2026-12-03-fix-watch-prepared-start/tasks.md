# Tasks

## 1. Classify a re-emitted head

- [x] 1.1 Read the `pr` review record (`pr-review.json`) and set `resume` only when a `pr` round reviewed the prepared head's tree.
- [x] 1.2 Emit a prepared head without a record for its first start, and keep a new head as a new round.
- [x] 1.3 Replace `skip_specs` with a MODIFIED delta: the `Same-head idempotency and new-head rounds` requirement states the resume condition, and the `Unpublished head` scenario states that a round reviewed the tree and a new `Prepared head without a round` scenario covers the first start.

## 2. Document and guard

- [x] 2.1 Add the prepared-without-record branch to the `docs/pr-review.md` session flow.
- [x] 2.2 Update the prepared/failed assertions and add the documentation keyword assertion.

## 3. Verify

- [x] 3.1 Run `node --test test/pr-review-watch.test.mjs`: 86 tests, 86 pass. The two failures read `/proc/<pid>/stat` and fail on macOS only; the CI runner is Linux.
- [x] 3.2 Confirm the new assertions fail against the previous classification: setting `resume: true` again fails both the prepared-head start test and the new-head test.
- [x] 3.3 Run `openspec validate fix-watch-prepared-start --strict`, `npm run openspec:check` and `npm run verify -- --base refs/remotes/origin/main`: 1848 tests, 1844 pass. The four failures are local-only: two read `/proc/<pid>/stat`, one asserts the record platform is not the running one, and one signal case passes 11/11 when run alone.
