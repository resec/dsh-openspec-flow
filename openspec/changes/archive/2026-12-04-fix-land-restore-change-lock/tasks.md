# Tasks

## 1. Restore the change lock

- [x] 1.1 In `lib/worktree/lock.js`, let `acquireLock` publish a given owner record in the lock it creates.
- [x] 1.2 In `lib/worktree/land.js`, when the handover fails before a fresh change lock is taken, re-create the released change lock under its original owner without waiting; keep a restore failure from replacing the handover failure.

## 2. Guard the restore

- [x] 2.1 In `test/worktree-land.test.mjs`, assert that a dead-owner lifecycle lock fails land, keeps the state `active` with its token and puts the change lock back under that token.
- [x] 2.2 Assert that a change lock missing before the handover stays missing.
- [x] 2.3 Assert that another owner taking the released lock during the handover keeps the handover failure as the reported error, names that owner, returns without waiting and leaves the foreign lock untouched.
- [x] 2.4 Confirm the contention case fails against the previous `land.js`: it reported `another operation holds the change lock` and dropped the handover failure.
- [x] 2.5 Assert that a main-move or fast-forward failure after the handover keeps the fresh change lock on disk with the active state's `lockToken` and `lockPid`.

## 3. Document

- [x] 3.1 Describe the restore in the land paragraph of `docs/apply-worktree.md`.

## 4. Verify

- [x] 4.1 Run `openspec validate fix-land-restore-change-lock --strict`, `npm run openspec:check`, `node scripts/check-requirement-length.mjs` and `npm run check:pr`.
- [x] 4.2 Run `npm run verify` on Node 24.
