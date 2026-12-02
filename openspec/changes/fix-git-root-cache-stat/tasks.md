# Tasks

## 1. Sign the cache entries

- [x] 1.1 Add a `.git` signature (`mtimeMs`, `ino`, `isDirectory()`, plus a
  content hash when `.git` is a file) in `lib/review/store.js`.
- [x] 1.2 Cache `{ signature, value }` per project root in `gitCommonDir()` and
  `gitTopLevel()`, re-resolve on a mismatch, and drop the entry when the
  resolution fails. Keep the exports, the parameters and the `undefined` result.

## 2. Guard the invalidation

- [x] 2.1 Assert that a stable repository resolves from the cache on a second
  call.
- [x] 2.2 Assert that replacing `.git` with a gitdir file for another repository
  returns the second repository's common dir and top level.
- [x] 2.3 Confirm both new assertions fail against the previous "return on hit"
  cache (`git stash push -- lib/review/store.js`).

## 3. Document the cache

- [x] 3.1 State the `.git` signature in `docs/review.md` and guard the phrase in
  `test/review-doc.test.mjs`.

## 4. Verify

- [x] 4.1 Run `node --test test/review-store-root.test.mjs test/review-doc.test.mjs`.
- [x] 4.2 Run `/tmp/b3/gates.sh fix-git-root-cache-stat` on Node 24 after the
  implementation commit: strict validation, `openspec:check`, the requirement
  length gate, the generated-skill check, `check:pr` and `npm run verify`.
