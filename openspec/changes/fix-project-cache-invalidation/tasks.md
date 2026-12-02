# Tasks

## 1. Make the positive probe follow the filesystem

- [x] 1.1 Record the `openspec/` entry's `mtimeMs` and `ino` with each positive cache entry, and compare it before trusting the entry.
- [x] 1.2 Drop the entry and re-probe when the directory is gone or is no longer a directory, and keep one `statSync` per assembly on the cache-hit path.
- [x] 1.3 Keep `isOpenSpecProject`'s signature and its `false` answer for a non-string or empty directory.

## 2. Guard the invalidation

- [x] 2.1 Assert in `test/policy.test.mjs` that a project whose `openspec/` root is deleted turns false, that recreating the root turns it true again, and that a same-named file is not a root.
- [x] 2.2 Assert the registered section follows the same transitions.
- [x] 2.3 Confirm the new assertions fail against the previous hit-is-true cache.

## 3. Verify

- [x] 3.1 Run `node --test test/policy.test.mjs` on Node 24.
- [x] 3.2 Run `npm run test:affected -- lib/policy.js` and `npm run verify` after the implementation commit, and record the test summary and the coverage verdict.
- [x] 3.3 Run `openspec validate fix-project-cache-invalidation --strict`, `npm run openspec:check`, `npm run check:requirement-length` and `npm run check:pr`.
