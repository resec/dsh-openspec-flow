# Tasks

## 1. Refuse a stopped landing

- [x] 1.1 In `listLandingCandidates`, refuse every recorded phase that is not an open phase, keeping the existing `review-failed` and already-landing reasons.
- [x] 1.2 Name the rebase conflict and the recovery (rerun `prepare` after resolving, or remove the label) in the `blocked` refusal.
- [x] 1.3 Name `state --forget` in the `tree-mismatch` refusal and `finish` (or `state --forget` when the pushed head is gone) in the `pushed` refusal, since `abandon` refuses both phases.

## 2. Document the recovery

- [x] 2.1 In `docs/pr-review.md`, state that a `blocked` landing is refused by `candidates` and how to recover.

## 3. Guard the discovery

- [x] 3.1 Assert that a landing recorded `blocked` leaves `candidates` empty and one `refused` entry naming the pull request, the phase, the error and the recovery.
- [x] 3.2 Walk the phases named in `docs/pr-review.md` and assert each one is refused instead of listed.
- [x] 3.3 Assert that a `tree-mismatch` refusal names `state --forget` and a `pushed` refusal names `finish`, and that neither says `abandon`.
- [x] 3.4 Assert that a phase the documentation does not name is refused by name instead of becoming a candidate.
- [x] 3.5 Confirm the new assertions fail with the previous candidate loop.

## 4. Verify

- [x] 4.1 Run `node --test test/pr-review-land.test.mjs` (107 passed).
- [x] 4.2 Run `node --test --test-name-pattern "candidates refuses a landing recorded blocked|every landing phase documented as stopped" test/pr-review-land.test.mjs` with the new refusal removed from `scripts/pr-review-land.mjs` (1 failed), then restored (2 passed).
- [x] 4.3 Run `npx openspec validate fix-landing-blocked-refused --strict` and `npm run openspec:check`.
