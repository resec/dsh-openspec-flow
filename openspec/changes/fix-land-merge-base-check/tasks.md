# Tasks

## 1. Compare the base GitHub reports

- [x] 1.1 Return `baseRefOid` from the landing gates and compare it with the recorded pre-merge main in `mergeLanding`.
- [x] 1.2 Name the recovery action in the refusal and leave `gh pr merge` uncalled.
- [x] 1.3 Rework "merge refuses when origin/main moved after prepare" to push to the remote and pin the tracking ref to the prepared tip, so only GitHub sees the move.

## 2. Pin the reviewed head

- [x] 2.1 Pass `--match-head-commit <head>` to `gh pr merge --rebase`.
- [x] 2.2 Record merge arguments in the fake `gh` and assert the flags with the reviewed head.

## 3. Document

- [x] 3.1 Describe the base comparison and the head pin in `docs/pr-review.md` and guard both phrases.

## 4. Verify

- [x] 4.1 Run `node --test test/pr-review-land.test.mjs` (100 tests, 100 pass); deleting the reported-base gate fails `merge refuses when GitHub reports a different base tip`.
- [x] 4.2 Run `openspec validate fix-land-merge-base-check --strict`, `npm run openspec:check`, `npm run check:requirement-length`, `npm run layout:check`, `node scripts/check-pr-change.mjs --base refs/remotes/origin/main` and `npm run verify -- --base refs/remotes/origin/main` on Node 24.
