# Proposal

## Why

On macOS the plain suite reports 1845 pass and 3 fail, all three host differences. Two of them trace to a production gap rather than a misplaced assertion: `processStartTime` reads `/proc/<pid>/stat`, which macOS does not mount, so every owner record carries `pidStart: null`, the run lock cannot compare an owner start time, and it falls back to the ten-minute age rule even though the `pr-review-pipeline` requirement already promises the comparison. Fixing the reader is in scope because that requirement covers every host; it is a portability gap, not a test-only repair. The third failure is a test that hardcodes `darwin` as a foreign platform. A contributor following CONTRIBUTING cannot get a green suite on macOS today.

## What Changes

- Read a process start time portably in `scripts/pr-review-watch.mjs`: keep `/proc/<pid>/stat` where it exists, and on a host without it read `ps -p <pid> -o lstart=` under `LC_ALL=C` and `TZ=UTC`, returning epoch seconds. An unreadable or unparsable result still yields `null`, so the age fallback stays.
- State in the `pr-review-pipeline` run-lock requirement that the start time is recorded on macOS and Linux, with the age rule as the fallback where the host exposes none, and pin that fallback with a scenario.
- Make the reader testable without a macOS host: inject the stat reader and the `ps` runner, cover the darwin path with a fixed `lstart` sample, and keep the Linux cross-check against `/proc`.
- Choose a platform other than the host's in the toolchain staleness test, so "a changed platform makes the record stale" holds on macOS too.
- Name both start-time sources in the run-lock paragraph of `docs/pr-review.md`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `pr-review-pipeline`: `Run lock recovery` now requires the owner start time to be recorded on macOS and Linux, with the ten-minute age rule as the fallback where the host exposes none. A scenario pins that fallback; the existing run-lock scenarios keep their content and the reclaim, refusal and reporting behavior is unchanged.

## Impact

- Changed code: `scripts/pr-review-watch.mjs`, `processStartTime` only. Lock acquisition, reclaim and release semantics, the owner file shape and the reclaim age are unchanged.
- Changed tests: `test/pr-review-watch.test.mjs`, `test/toolchain.test.mjs`.
- Changed documentation: `docs/pr-review.md`.
- No plugin runtime change: `lib/` and `index.js` are untouched, so the bundle, the coverage scope and `dist/` do not change.
- No dependency, configuration, schema-version or CI change; no macOS CI job is added.
