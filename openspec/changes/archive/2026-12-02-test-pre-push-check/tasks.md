# Tasks

## 1. Replace the stale prose guard

- [x] 1.1 Move the case into `test/check-pre-push.test.mjs`, which already builds the same fixture, spawn `scripts/check-pre-push.mjs` in a temporary project, and assert the gate's decision instead of spec text; delete `test/pre-push-spec.test.mjs` with its archived `draft-review-length-gate` constant and `splitSpec()`, and verify `node --test test/check-pre-push.test.mjs` passes.
- [x] 1.2 Read `test/check-pre-push.test.mjs` and add only its missing case: an in-progress change whose delta fails the full `openspec validate --all --strict` does not block the main-only gate. Assert the full check fails first so the fixture cannot pass vacuously.
- [x] 1.3 Confirm the new test fails when the gate stops scoping: temporarily change the first validation to `validate --all --strict`, run the test, restore the script, and note the result.

## 2. Verification

- [x] 2.1 Run `npm run verify` on Node 24, `npm run openspec:check`, `npm run check:requirement-length` and `npm run check:pr -- --base refs/remotes/origin/main` on the committed tree and record the results.
