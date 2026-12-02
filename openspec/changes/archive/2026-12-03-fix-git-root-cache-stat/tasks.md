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
- [x] 2.3 Assert the same-type replacements, each isolating one signature
  component: a `.git` file rewritten to name another gitdir with the entry
  pinned to a whole-second timestamp (content hash), a linked worktree removed
  and re-added at the same path from a second repository, a `.git` directory
  replaced by another repository's copy with the entry pinned to the same
  whole-second timestamp (`ino`), and a touched `.git` file and a touched
  `.git` directory of the same repository (`mtimeMs`).
- [x] 2.4 Confirm every new assertion fails against the previous "return on
  hit" cache and against a signature with the matching component removed.

## 3. Document the cache

- [x] 3.1 State the `.git` signature in `docs/review.md` and guard the phrase in
  `test/review-doc.test.mjs`.

## 4. Verify

- [x] 4.1 Run `node --test test/review-store-root.test.mjs test/review-doc.test.mjs`.
- [x] 4.2 Run `npx openspec validate --all --strict`, `npm run openspec:check`,
  `npm run check:requirement-length`, `npm run layout:check` and
  `npm run check:pr` on Node 24: all pass.
- [x] 4.3 Run `npm run verify -- --base refs/remotes/origin/main` after the
  implementation commit: 1976 tests, all pass; coverage plugin line 98.79%,
  branch 93.99%, function 99.42%, new code 97.53%/90.00%/100%, no violations.
