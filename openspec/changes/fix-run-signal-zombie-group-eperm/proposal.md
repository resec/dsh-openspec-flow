# Proposal

## Why

`scripts/run-signal.mjs` stops a test run's process group and waits for it to disappear, but it recognizes only `ESRCH` as "gone". On macOS, a group whose members have exited but are not yet reaped by the parent answers `EPERM` to `kill(-pgid, 0)` until the reap happens. Under the full suite's eight-file concurrency the reap can lag the poll, `stopRunChild` throws the `EPERM`, and `test/run-signal.test.mjs`'s `spawnRunChild starts the leader of its own process group` fails intermittently. The same failure was recorded on a macOS host on 2026-11-25 as "kill EPERM" and appeared again on 2026-12-01 as the only failure in 1850/1851 tests; the file passes 11/11 when run alone.

## What Changes

- `stopRunChild` treats `EPERM` from both the group `SIGKILL` and the group poll as "the group still exists": it keeps polling until `ESRCH` or the existing 250 ms bound instead of throwing.
- The function takes an injectable kill operation (defaulting to `process.kill`) so the `EPERM` branch is testable on Linux, where a zombie-only group answers success.
- A regression test in `test/run-signal.test.mjs` pins the `EPERM` → `ESRCH` sequence for the poll and for the `SIGKILL` step.
- Unchanged: `signalRunChild`, the no-process-group platform branch, the 250 ms bound, and the stop-then-remove order.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `development-workflow`: stopping a run's process group must keep waiting when the platform reports an exited-but-unreaped group with `EPERM`, instead of treating it as a stop failure.

## Impact

- Changed code: `scripts/run-signal.mjs`.
- Changed tests: `test/run-signal.test.mjs`.
- No plugin runtime (`lib/`, `index.js`) change, no dependency, workflow, coverage-baseline or `dist/` change.
- Reproduce on macOS: kill a detached child, busy-wait 20 ms so the parent cannot reap it, then probe `kill(-pid, 0)`; the probe answers `EPERM`. On Linux the same probe answers success.
