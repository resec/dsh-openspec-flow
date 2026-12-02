# Tasks

## 1. Move the read into the lock

- [x] 1.1 Write `changerSessionId`, re-read the record and recompute the current object hash in one `withReviewLock` section (`readWaitedReview`).
- [x] 1.2 Keep the lock-contended path: warn with the same message and fall back to the record the caller read before the lock; every other failure propagates.
- [x] 1.3 Judge readiness and the projected `currentObjectHash` from the recomputed hash; leave the reasons and the result keys unchanged.
- [x] 1.4 Extract `reviewObjectHash` and use it for `wait`, `dispose` and `extend`.

## 2. Guard the behaviour

- [x] 2.1 Assert that `wait` returns `ready: false`, the changed-artifacts reason, the `resume` action and a `currentObjectHash` differing from `objectHash` after `tasks.md` changes.
- [x] 2.2 Assert that a missing `intent.md` falls back to the recorded hash instead of throwing.
- [x] 2.3 Confirm the 2.1 case fails with the recorded `objectHash` restored, that the 2.2 case only guards the `intent === undefined` fallback (it passes against the base file and fails against a version that reads the intent without that guard), and that the non-contention case fails with `lib/tools/review.js` stashed.

## 3. Document

- [x] 3.1 Say in `docs/review.md` that the `wait` read and hash recomputation are lock-scoped.

## 4. Verify

- [x] 4.1 Run `node --test test/review-wait.test.mjs` (46 pass).
- [x] 4.2 Run the instrumented suite on Node 24 after the implementation commit: 1954 tests, 1952 pass, 2 pre-existing `test/pr-review-watch.test.mjs` start-time failures that also fail on `origin/main` here; coverage plugin line 98.72%, branch 93.91%, function 99.42%, new code 100%/100%/100%, no violations.
- [x] 4.3 Run `/tmp/b3/gates.sh fix-wait-locked-reread`: strict validation, `openspec:check`, requirement length, generated skills and `check:pr` pass; `verify` reports only the two pre-existing start-time failures.
