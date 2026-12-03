# Tasks

## 1. Keep a pending removal tracked

- [x] 1.1 Keep the watch entry of a tracked pull request whose `ownerReview` head is still recorded in `cleanupClosedPullRequests`, removing its checkout and apply state, so a failed removal stays visible to reconcile.
- [x] 1.2 Record the exception in a `pr-review-pipeline` delta that rewrites `Apply-state cleanup` and adds the scenario for the closed pull request whose label removal failed, replacing the earlier `skip_specs: true` justification.

## 2. Guard the retry

- [x] 2.1 Add a test that fails the first remove-label on a closed pull request, runs cleanup, and asserts the next reconcile removes it exactly once.
- [x] 2.2 Confirm the test fails when the cleanup exemption is reverted.
- [x] 2.3 Assert that the retained cleanup keeps the watch entry and removes its checkout and apply state, and that the successful cleanup drops the entry along with the checkout and apply state it finds.

## 3. Document and verify

- [x] 3.1 Note the kept entry in `docs/pr-review.md`.
- [x] 3.2 Run `node --test test/pr-review-owner-review.test.mjs test/pr-review-watch.test.mjs` (45 passed).
- [x] 3.3 Run `npm run verify` on Node 24 and record the test summary and the coverage verdict.
