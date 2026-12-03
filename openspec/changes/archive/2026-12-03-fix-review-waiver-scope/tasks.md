# Tasks

## 1. Scope the waiver

- [x] 1.1 Record the round number and the object hash of the unreported round in `reviewerWaived` when `waive-reviewer` is approved.
- [x] 1.2 Let the waiver skip only the missing report of that round on that object; run the verdict check whenever the latest round has a report.
- [x] 1.3 Treat a later round as unwaived in readiness, in `wait` and in the wait deadline, and keep the reviewer wake and the draft round watch for it.

## 2. Guard the behavior

- [x] 2.1 Assert in `test/review-unit.test.mjs` that the waiver covers its own round and object only, that a later `blocked` or `changes-requested` verdict and a later missing report fail readiness, and that a waiver without a recorded round keeps its scope.
- [x] 2.2 Assert the refreshed round after a waiver in `test/review-reviewer.test.mjs` (a blocked or changes-requested report keeps `openspec_apply_next` refused), `test/review-wait.test.mjs` (the wait waits and the deadline wakes the changer) and `test/review-watch.test.mjs` (the refreshed round arms its own watch). `resume` refreshes the same round instead of opening a new one, so no test opens round 2 after a waiver.
- [x] 2.3 Confirm the new assertions fail against the previous implementation.

## 3. Sync the documents

- [x] 3.1 State the waiver scope in the unavailable-reviewer row of `docs/review.md` and guard it in `test/review-doc.test.mjs`.

## 4. Verify

- [x] 4.1 Run `node --test test/review-unit.test.mjs test/review-reviewer.test.mjs test/review-watch.test.mjs test/review-wait.test.mjs test/review-doc.test.mjs` with Node 24 active and verify every test passes; with `lib/review/readiness.js` and `lib/tools/review.js` stashed, verify the waiver assertions fail.
- [x] 4.2 Run `openspec validate fix-review-waiver-scope --strict`, `npm run openspec:check`, `node scripts/check-requirement-length.mjs`, `node scripts/check-generated-skills.mjs --base <merge-base>`, `npm run check:pr` and `npm run verify` with Node 24 active and verify the test suite and the coverage gate pass.
