# Tasks

## 1. Read the head tree

- [x] 1.1 Add `tasksAt(head, name)` to `scripts/check-pr-change.mjs`, reading `openspec/changes/<name>/tasks.md` with `git show <head>:<path>` instead of the working tree.
- [x] 1.2 Call it from `main` for every change the diff touches, so the default `--head HEAD` run reads the same revision as `changedPaths`.
- [x] 1.3 Keep the two missing-file senses: `undefined` when the head keeps the change directory without `tasks.md`, `null` when the head removes the whole change.

## 2. Guard the reading

- [x] 2.1 Give the merge fixture a `baseTasks` text and a `worktree` option that returns the checkout to the base commit.
- [x] 2.2 Assert a run whose head unchecks a task while the working tree stays on the base commit exits nonzero and names that task.
- [x] 2.3 Assert the reverse: a head that completes the task the base leaves open passes while the working tree still shows it open.
- [x] 2.4 Assert a head that keeps the change but drops `tasks.md` still fails.
- [x] 2.5 Confirm 2.2 fails against the previous working-tree read (`git stash push -- scripts/check-pr-change.mjs`).

## 3. Document the revision

- [x] 3.1 Name the `--head` commit in the pull-request change-check section of `CONTRIBUTING.md` and assert the sentence in `test/contributor-docs.test.mjs`.

## 4. Verify

- [x] 4.1 Run `node --test test/check-pr-change.test.mjs test/contributor-docs.test.mjs`: 33 passed, 0 failed.
- [x] 4.2 Run `openspec validate fix-check-pr-reads-head --strict` and `npm run openspec:check`: valid, 190 passed, 0 failed.
- [x] 4.3 Run `node scripts/check-pr-change.mjs --base origin/main` (`change check: ok`) and `npm run verify` on Node 24: 1933 passed, 0 failed; plugin coverage line 98.81%, branch 93.86%, function 99.42%, no violation.
