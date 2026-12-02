# Tasks

## 1. Cover the archive gate

- [x] 1.1 Add `test/archive-unchecked.test.mjs`: a minimal project with one active change whose `tasks.md` leaves a task unchecked, driven through `openspec_archive` against the real bundled CLI.
- [x] 1.2 Assert the refusal names the change and the incomplete count, and that the task file, the active change and the archive directory are untouched.
- [x] 1.3 Add the control: with the same task checked, the same path archives the change and merges its delta spec.

## 2. Confirm the cases bite

- [x] 2.1 Change the unchecked task to checked and confirm the refusal case fails with "Missing expected rejection".
- [x] 2.2 Remove the plugin's task gate from `lib/archive.js` and confirm both refusal cases fail the same way, then restore the file.

## 3. Verify

- [x] 3.1 Run `node --test test/archive-unchecked.test.mjs` on Node 24.
- [x] 3.2 Run `/tmp/b3/gates.sh test-archive-unchecked-tasks` and record the test and coverage summary.
- [x] 3.3 Run `openspec validate test-archive-unchecked-tasks --strict`, `npm run openspec:check` and `node scripts/check-pr-change.mjs`.
