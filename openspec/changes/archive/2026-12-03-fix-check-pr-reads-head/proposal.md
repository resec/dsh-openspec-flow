# Proposal

## Why

`check:pr` decides whether a pull request carries an unchecked task, but it read `openspec/changes/<name>/tasks.md` from the working tree while every other input came from the `--base` and `--head` commits. A local pre-check that passes `--head` therefore reports the working tree's task marks, not the pull request's: with the working tree on the base commit and the head commit unchecking a task, the gate exits 0; with the working tree unchecked and the head commit complete, it rejects a pull request CI accepts. The contributor spec requires the change's `tasks.md` to carry no unchecked task when the pull request is opened, so the gate must read the head commit's tree.

## What Changes

- Read a change's `tasks.md` with `git show <head>:openspec/changes/<name>/tasks.md` instead of `readFileSync` on the working tree, so the default `--head HEAD` run reads the same revision the diff uses.
- Keep the two missing-file senses: a head without `tasks.md` while the change directory survives is a failure, and a head that removes the whole change directory is a revert and passes.
- Extend `test/check-pr-change.test.mjs` with a fixture that leaves the working tree on the base commit, once with the head unchecking a task (must fail) and once with the head completing a task the base leaves open (must pass), plus a head that keeps the change but drops `tasks.md` (must fail).
- Name the revision `check:pr` reads in `CONTRIBUTING.md` and guard the sentence in `test/contributor-docs.test.mjs`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. `contributor-workflow` already requires the change's `tasks.md` to hold no unchecked task when the pull request is opened and rejects a pull request that carries one; only the reading side was incomplete, so this change sets `skip_specs: true`.

## Impact

- `scripts/check-pr-change.mjs`: `tasksAt(head, name)` replaces the working-tree read; the `undefined` and `null` senses of `tasksByChange[name]` are unchanged.
- `test/check-pr-change.test.mjs`: a `baseTasks` / `worktree` option on the merge fixture and two new tests.
- `CONTRIBUTING.md`: one sentence in the pull-request change-check section.
- `test/contributor-docs.test.mjs`: one assertion on that sentence.
- No payload, record, dependency, workflow, hook, coverage-baseline or `dist/` change.
