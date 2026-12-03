# Tasks

## 1. Guard the disposition

- [x] 1.1 In `lib/review/report.js`, share one closed predicate with readiness and refuse a disposition only when it holds; the error names the current status, says the finding is closed and directs no further disposal.
- [x] 1.2 In `docs/review.md`, state that a `verified` or `waived` finding cannot be disposed again.

## 2. Assert the refusal

- [x] 2.1 In `test/review-unit.test.mjs`, assert that `disposeFinding` refuses both closed statuses and leaves the finding unchanged, and that a waived record without approval or a verified record without a later round stays disposable.
- [x] 2.2 In `test/review-draft.test.mjs`, assert for a draft review that the single form, `waive` and a `dispositions` batch are refused on a closed finding and that the record bytes and the passed state do not change.
- [x] 2.3 In `test/review-apply.test.mjs`, assert the same refusal and batch atomicity for an apply review.
- [x] 2.4 Confirm the new assertions fail with the precondition removed.

## 3. Verify

- [x] 3.1 Run `node --test test/review-unit.test.mjs test/review-draft.test.mjs test/review-apply.test.mjs test/review-doc.test.mjs` (252 tests pass; with the predicate narrowed back to the status check, the repair cases fail on `finding R1-01 is already waived and closed`).
- [x] 3.2 Run `openspec validate fix-review-disposition-state --strict`, `npm run openspec:check`, `node scripts/check-requirement-length.mjs` and `npm run verify -- --base refs/remotes/origin/main`.
