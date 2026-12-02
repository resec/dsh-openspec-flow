# Tasks

## 1. Move the read into the lock

- [x] 1.1 Write `changerSessionId`, re-read the record and recompute the current object hash in one `withReviewLock` section (`readWaitedReview`).
- [x] 1.2 Keep the lock-contended path: warn with the same message and return from an unlocked read.
- [x] 1.3 Judge readiness and the projected `currentObjectHash` from the recomputed hash; leave the reasons and the result keys unchanged.
- [x] 1.4 Extract `reviewObjectHash` and use it for `wait`, `dispose` and `extend`.

## 2. Guard the behaviour

- [x] 2.1 Assert that `wait` returns `ready: false`, the changed-artifacts reason, the `resume` action and a `currentObjectHash` differing from `objectHash` after `tasks.md` changes.
- [x] 2.2 Assert that a missing `intent.md` falls back to the recorded hash instead of throwing.
- [x] 2.3 Confirm the new cases fail with the recorded `objectHash` restored and with `lib/tools/review.js` stashed.

## 3. Document

- [x] 3.1 Say in `docs/review.md` that the `wait` read and hash recomputation are lock-scoped.

## 4. Verify

- [x] 4.1 Run `node --test test/review-wait.test.mjs` (44 pass).
- [ ] 4.2 Run `npm run verify` on Node 24 after the implementation commit and record the test summary and coverage numbers.
- [ ] 4.3 Run `/tmp/b3/gates.sh fix-wait-locked-reread`.
