# Tasks

## 1. Move the draft policy work under the lock

- [x] 1.1 Enter `withReviewLockAsync` in `draftReviewEntry` before `ensurePolicy`, the `reviewerModel` migration, the resume intent check and `draftObject`, keeping the check order and every error message.
- [x] 1.2 Recompute the `self-report` current hash (draft object or apply git tree) inside `withReviewLock`, before the record is re-read.

## 2. Pin the ordering

- [x] 2.1 Assert a start under a held lock writes no `policy.json`, no `review.json` and no `.gitignore` line, and succeeds once the lock is free.
- [x] 2.2 Assert a resume under a held lock reports the holder instead of judging a changed intent, and still reports the intent verdict once the lock is free.
- [x] 2.3 Assert a self-report under a held lock reports the holder instead of reading a missing intent, and still reports the missing intent once the lock is free.
- [x] 2.4 Assert a second start reports the holder while a gated reviewer activation holds the lock, and that the record's `policyHash` matches the policy left on disk.
- [x] 2.5 Assert a disabled draft policy still refuses the start with the same error and writes no record.
- [x] 2.6 Confirm 2.1-2.3 fail against the previous implementation (`git stash push -- lib/tools/review.js`): the start, resume and self-report ordering tests fail; the holder test in 2.4 passes either way because it asserts serialization, not the write point.
- [x] 2.7 Assert a first start whose policy build fails (`modelSelection: null`) reports `no current model is available` and leaves no review directory (`existsSync(reviewDir(root)) === false`), and that it fails when the `lib/review/store.js` cleanup is removed.

## 3. Document the ordering

- [x] 3.1 Name the lock ordering in the policy-locking section of `docs/review.md`.

## 4. Verify

- [x] 4.1 Run `node --test test/review-write-lock.test.mjs`, `test/review-draft.test.mjs`, `test/review-apply.test.mjs`, `test/review-unit.test.mjs`, `test/review-model.test.mjs` and `test/policy.test.mjs`.
- [x] 4.2 Run `npm run verify -- --base refs/remotes/origin/main` on Node 24. A macOS host collects 1851 tests and reports 1847 pass / 4 fail; the four are host-specific (two `/proc`-based start-time cases, the recorded `platform: 'darwin'` staleness and a concurrent `kill EPERM` in `run-signal`), and a suite with any failing test carries no coverage verdict. The passing evidence is the `verify` job of CI run 46443909486 for `16f407d`: 1851 pass / 0 fail with plugin coverage 98.74% lines, 93.75% branches and 99.29% functions.
- [x] 4.3 Run `npx openspec validate fix-review-writes-under-lock --strict`, `npm run openspec:check`, `node scripts/check-requirement-length.mjs`, `node scripts/check-generated-skills.mjs` and `node scripts/check-pr-change.mjs`: all pass.
