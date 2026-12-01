# Tasks

## 1. Narrow the archive whitelist

- [x] 1.1 Accept only the manifest change's own archived directory, classified by `isArchiveDirectoryName` from `lib/worktree/land.js` so a date-prefixed change name keeps its bare directory, and keep `openspec/specs/` and deletions under the former directory.

## 2. Align the documentation

- [x] 2.1 Rewrite the archive check bullet in `docs/land-push.md` to the narrowed rule.

## 3. Guard both directions

- [x] 3.1 Add a test that a normal archive commit (own directory and specs) passes.
- [x] 3.2 Add a test that an archive commit touching another archived change is refused and names the path.
- [x] 3.3 Confirm the refusal test fails against the previous whitelist.
- [x] 3.4 Add a date-prefixed change case: the bare-name archive is accepted and a directory adding a second date prefix is refused; both fail against the previous whitelist (2 failed before the fix, 2 passed after).

## 4. Verify

- [x] 4.1 Run `node --test test/push-landed.test.mjs` (21 passed).
- [x] 4.2 Run `npm run test:affected -- scripts/push-landed.mjs test/push-landed.test.mjs docs/land-push.md` and `npm run verify` on Node 24 — both exit 0.
