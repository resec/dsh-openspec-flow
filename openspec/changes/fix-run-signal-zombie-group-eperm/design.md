# Design

## Context

See `proposal.md` - Why. `scripts/run-signal.mjs` exports `stopRunChild`, which sends `SIGKILL` to the run's process group and then polls `kill(-pgid, 0)` until `ESRCH` or a 250 ms bound. Both the signal and the poll currently treat every error except `ESRCH` as fatal. On macOS a group whose members have exited but are not yet reaped answers `EPERM` to that poll, so a reap that lags one poll interval turns a normal stop into a thrown error.

## Goals / Non-Goals

- Goal: a stop issued by the test entrypoints completes on macOS under the same load the suite exercises, without turning an exited-but-unreaped group into a failure.
- Goal: the `EPERM` branch is covered by the Linux test suite, where the real system call never produces it.
- Non-Goal: changing `signalRunChild`, the no-process-group platform branch, the stop bound, or the stop-then-remove order.
- Non-Goal: making the test tolerate a stop that genuinely never completes; the bound and the caller's wait are unchanged.

## Decisions

### Decision 1: `EPERM` from the group probe means "still there", not "stop failed"

`stopRunChild` keeps polling when either the group `SIGKILL` or the group poll answers `EPERM`, and raises any other error as before. Rationale: on the affected platform the answer is produced by unreaped members, which the reap turns into `ESRCH`; the poll loop yields between attempts, so the reap can run. The alternatives are worse:

- Returning success on `EPERM` skips the wait and reports a group as gone while its members may still be unreaped; the caller's `waitUntil` would then be the only guard.
- Raising on `EPERM` is the current defect.
- Increasing the bound cannot help because the error is raised before the wait starts.

The 250 ms bound still caps the wait; on timeout the function returns as it does today and `finishRun` then removes the run root. The test helper's `waitUntil` is not a production guard, so the bound is the only limit on a persistent `EPERM` answer.

### Decision 2: An injectable kill operation

`stopRunChild` gains an optional third parameter, the kill operation, defaulting to `process.kill`. The regression test passes a fake that answers `EPERM` and then `ESRCH`, which exercises the branch on Linux. The alternatives were to monkey-patch `process.kill` in the test, which leaks into other tests in the same process, or to test only on macOS, which leaves the branch uncovered in CI. The default keeps every existing call site and the published signature unchanged. The regression cases record the injected calls and assert the sequence, a persistent-`EPERM` case that must return at the bound rather than spin, and an `EACCES` case that must still reject; a plain "resolves" assertion would also accept the immediate-return alternative Decision 1 rejects.

## Risks / Trade-offs

- A genuine permission error (a group holding another user's process) is now waited out instead of raised immediately; after the bound the stop returns and the caller proceeds. The entrypoint owns the group it started, so this case is not expected; the bounded wait keeps it from hanging.
- The new parameter is part of the module's exported surface; a caller that passes `platform` positionally is unaffected because the new parameter follows it.

## Migration Plan

None: no data, configuration or dependency change. Rollback is a revert of the two files.
