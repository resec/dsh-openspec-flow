# Tasks

## 1. Correct the requirement

- [x] 1.1 Add the migration-marker sentence to the `Legacy cards remain readable after the shared-root upgrade` description in the `review-cards` delta, keeping every scenario.
- [x] 1.2 Confirm the shipped reader agrees: `lib/review/store.js` writes `<shared root>/.migrated/<record name>` and `lib/review/settings.js` skips legacy cards once the record or that marker exists.
- [x] 1.3 Confirm `docs/review.md` already documents the marker and needs no edit.

## 2. Guard the sentence

- [x] 2.1 Assert in `test/review-cards.test.mjs` that the requirement body names `.migrated/<record name>` under the shared root and says the marker ends the fallback.

## 3. Verify

- [x] 3.1 Remove the new sentence and confirm the new assertion fails, then restore it: 17 tests, 1 fail, `AssertionError [ERR_ASSERTION]: the body names where the migration marker is written`; restored, 17 pass.
- [x] 3.2 Run `node --test test/review-cards.test.mjs`: 17 tests, 17 pass, 0 fail.
- [x] 3.3 Run `openspec validate docs-legacy-card-marker --strict` (valid) and `npm run openspec:check` (190 passed, 0 failed).
- [x] 3.4 Run `/tmp/b3/gates.sh docs-legacy-card-marker`: strict validation, `openspec:check`, the requirement length gate, the generated-skill check and `check:pr` all pass; `npm run verify` finishes with 1932 tests, 1932 pass, 0 fail and coverage 98.79-98.81% lines / 93.90-93.94% branches / 99.42% functions, no violations. The description is 498 characters, under the 500 limit.
