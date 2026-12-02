# Tasks

## 1. Keep the archived state

- [x] 1.1 Treat a missing checkout, a missing branch or `cleanup.worktreeRemoved: true` as a finished cleanup and return without deleting the state, the seal ref or the cleanup record.
- [x] 1.2 Delete the seal ref and the state file only on the path that removes the checkout.

## 2. Cover both paths

- [x] 2.1 Assert the state, the seal ref and the cleanup record survive when no cleanup was recorded and the checkout is gone.
- [x] 2.2 Assert they survive when `worktreeRemoved` is `false` and the checkout is gone.
- [x] 2.3 Keep the existing behaviour when `worktreeRemoved` is `true` and `branchRemoved` is `false`.
- [x] 2.4 Assert an archived checkout that still exists is removed with its state and seal ref, and its branch is kept.
- [x] 2.5 Confirm cases 2.1 and 2.2 fail against the previous implementation.
- [x] 2.6 Update the `remove` row in `README.md` and the remove paragraph in `docs/apply-worktree.md` for the kept archived state, and cover the wording in `test/apply-worktree-doc.test.mjs`.
- [x] 2.7 Give the two root-resolution remove cases a registered checkout and branch, so a failed root resolution still has a checkout to remove.

## 3. Verify

- [x] 3.1 Run `node --test --test-name-pattern="remove" test/worktree-land.test.mjs`.
- [x] 3.2 Run `npm run verify -- --base refs/remotes/origin/main`: strict validate, `npm run openspec:check`, the requirement length gate, the generated-skill check, `check:pr` and `npm run verify` (1955 tests, plugin coverage 98.81/93.91/99.42, new code 100/100/100).
