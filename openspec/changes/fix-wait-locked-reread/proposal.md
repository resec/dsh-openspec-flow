# Proposal

## Why

`wait` recorded `changerSessionId` under the review-directory lock, then released it and read the record back without the lock, and its readiness calculation compared against the record's own `objectHash`. A commit or artifact edit that landed after the session write and before that read was therefore invisible: `wait` answered `ready` with `openspec_apply_next` for an object the reviewer never saw. `change-review` already requires the result to come from a post-write read inside the lock and to treat a changed object as not ready.

## What Changes

- Run the session write, the post-write record read and the current-hash recomputation in one `withReviewLock` critical section, so the hash comes from the same read as the record. A lock held by another writer still warns and falls back to the record the caller read before the lock; a record that vanished or cannot be written is refused instead of arming a wait against it.
- Decide readiness from the recomputed hash (worktree `HEAD` tree for `tree` entries, re-hashed artifacts and intent for `directory` entries) instead of the recorded `objectHash`. The error text and the result shape stay unchanged.
- Share that hash computation with `dispose` and `extend`, which already recompute it inline, so the three call sites cannot drift.
- Add a `wait` test that edits `tasks.md` after the reviewer report and asserts a not-ready result naming the changed artifacts.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. `change-review` already requires the post-write in-lock read ("The result SHALL come from a post-write read that re-reads inside the lock") and already requires a changed artifact hash to make the review not ready ("Artifacts change after the review"), so this change sets `skip_specs: true`; only the implementation lagged.

## Impact

- `lib/tools/review.js`: `wait` runs its write and read under one lock, and a `reviewObjectHash` helper replaces the two inline recomputations.
- `test/review-wait.test.mjs`: three new cases — the changed-artifact wait, the missing-intent fallback, and a write that fails for a reason other than lock contention.
- `docs/review.md`: the `wait` paragraph now says the read and the hash recomputation are lock-scoped.
- No payload, record-schema, dependency, workflow, hook, coverage-baseline or `dist/` change; no `package.json` or `package-lock.json` change.
