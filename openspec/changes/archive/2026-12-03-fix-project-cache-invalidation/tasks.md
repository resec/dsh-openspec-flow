# Tasks

## 1. Make the positive probe follow the filesystem

- [x] 1.1 Remove the positive cache and stat `<cwd>/openspec` on every assembly, so a removed or renamed root is reported on the next call.
- [x] 1.2 Keep one `statSync` per assembly and drop the extra identity signature the cache compared.
- [x] 1.3 Keep `isOpenSpecProject`'s signature and its `false` answer for a non-string or empty directory.

## 2. Guard the invalidation

- [x] 2.1 Assert in `test/policy.test.mjs` that a project whose `openspec/` root is deleted turns false, that recreating the root turns it true again, and that a same-named file is not a root.
- [x] 2.2 Assert the registered section follows the same transitions.
- [x] 2.3 Confirm the new assertions fail against the previous hit-is-true cache.

## 3. Verify

- [x] 3.1 Run `node --test test/policy.test.mjs` on Node 24.
- [x] 3.2 Run `npm run test:affected -- lib/policy.js` and `npm run verify -- --base refs/remotes/origin/main` after the implementation commit: 1973 tests, all pass; coverage plugin line 98.80%, branch 93.92%, function 99.42%, new code 100%/100%, no violations.
- [x] 3.3 Run `openspec validate fix-project-cache-invalidation --strict`, `npm run openspec:check`, `npm run check:requirement-length` and `npm run check:pr`.
