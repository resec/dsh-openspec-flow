# Tasks

## 1. Branch the start-time tests

- [x] 1.1 Probe `processStartTime(process.pid)` in the identity test; assert `^\d+$` and the Linux `/proc` field when a number comes back, and the ten-minute age rule when it is `null`.
- [x] 1.2 Branch the reused-PID test: reclaim on a differing start time, hold a fresh lock and reclaim only an aged owner without one.

## 2. Cover both paths on any host

- [x] 2.1 Add a test that injects a start-time reader, asserting the age fallback at and past the reclaim age and the identity rule at any age.
- [x] 2.2 Give `isStaleRunLockOwner` an injected start-time reader that defaults to `processStartTime`.

## 3. Verify

- [x] 3.1 Run `node --test test/pr-review-watch.test.mjs` on this host (88 passing) and with `ps` shadowed by a failing stub (88 passing); the same file failed two tests before the change.
- [x] 3.2 Confirm the assertions have teeth: `ageMs >= reclaimAge` in the fallback fails `a host without a start time judges the lock by its age alone`.
- [x] 3.3 Run `/tmp/b3/gates.sh test-run-lock-ps-portability` (openspec strict, `openspec:check`, length gate, generated skills, `check:pr`, `npm run verify`).
