# Tasks

## 1. Correct the requirement

- [ ] 1.1 Add the migration-marker sentence to the `Legacy cards remain readable after the shared-root upgrade` description in the `review-cards` delta, keeping every scenario.
- [ ] 1.2 Confirm the shipped reader agrees: `lib/review/store.js` writes the marker, `lib/review/settings.js` skips legacy cards once it exists.
- [ ] 1.3 Confirm `docs/review.md` already documents the marker and needs no edit.

## 2. Guard the sentence

- [ ] 2.1 Assert in `test/review-cards.test.mjs` that the requirement body names `.migrated/<record name>` under the shared root and says the marker ends the fallback.

## 3. Verify

- [ ] 3.1 Remove the new sentence and confirm the new assertion fails, then restore it.
- [ ] 3.2 Run `node --test test/review-cards.test.mjs`.
- [ ] 3.3 Run `openspec validate docs-legacy-card-marker --strict` and `npm run openspec:check`.
- [ ] 3.4 Run `/tmp/b3/gates.sh docs-legacy-card-marker`.
