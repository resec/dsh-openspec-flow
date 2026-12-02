# Proposal

## Why

`test/pr-review-watch.test.mjs` required `processStartTime` to return a number for this process. A sandboxed host refuses `ps` with EPERM and exposes no `/proc`, so the implementation returns `null` as the run-lock spec requires, and two tests failed there: the start-time identity test asserted `^\d+$` unconditionally, and the reused-PID test compared against a `null` start time and expected a fresh lock to be reclaimed.

## What Changes

- Probe `processStartTime(process.pid)` once and branch the start-time identity test: a number is asserted to match `^\d+$` and, on Linux, to be the `/proc` start field; `null` is asserted to fall back to the ten-minute age rule (a lock at the reclaim age is held, past it is stale).
- Branch the reused-PID test: with a start time the differing identity reclaims the lock, without one a fresh lock is held and only an aged owner is reclaimed.
- Add a host-independent test that injects a start-time reader, so the age fallback and the identity rule are both asserted on a host where `ps` works.
- Give `isStaleRunLockOwner` an injected start-time reader (defaulting to `processStartTime`); it adds no behaviour.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. The run-lock requirement already says a host without a start time falls back to the ten-minute age rule, and the implementation does that; only the tests assumed a readable start time, so this change sets `skip_specs: true`.

## Impact

- `test/pr-review-watch.test.mjs`: the two tests and one injected-reader test.
- `scripts/pr-review-watch.mjs`: the `isStaleRunLockOwner` parameter list only.
- No payload, state, dependency, workflow, hook, coverage-baseline or `dist/` change.
