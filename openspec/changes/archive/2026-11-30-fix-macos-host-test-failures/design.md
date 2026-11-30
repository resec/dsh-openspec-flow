# Design

## Context

See `proposal.md` for motivation. `scripts/pr-review-watch.mjs` records `pidStart` through `processStartTime(pid)` in the run-lock owner file, and compares it in `isStaleRunLockOwner` and `releaseRunLock`. The function currently parses field 22 of `/proc/<pid>/stat` after the final `)`, which is Linux-only. The module already imports `spawnSync` for other commands, so the process table is available without a new dependency. The requirement this honors is `Run lock recovery` in `openspec/specs/pr-review-pipeline/spec.md`.

## Goals / Non-Goals

Goals:

- One value per process that stays stable for the life of the process and differs for a reused PID on every host CONTRIBUTING supports.
- The darwin source runs in the Linux suite, so CI cannot regress it without a macOS host.

Non-Goals:

- Windows support beyond the existing degradation: when no source yields a value, the age rule still decides.
- A macOS CI job. macOS stays a local verification target per `contributor-workflow`.
- Changing the owner file schema, the reclaim age or the lock acquisition, reclaim and release flow.

## Decisions

### `/proc` first, `ps` fallback

On Linux keep field 22 of `/proc/<pid>/stat` exactly as today: raw clock ticks since boot, an opaque stable string. Only when that read fails or yields no numeric field, run `ps -p <pid> -o lstart=` with `LC_ALL=C` and `TZ=UTC`, trim the line, parse it as `Date.parse('<line> UTC')` and return `Math.floor(ms / 1000)` as a decimal string. `ps` is present on both supported hosts, and `lstart` is the absolute start time, not an elapsed time.

Alternatives considered:

- `ps -o etime=` returns elapsed time, which changes every second and cannot identify a process across two reads.
- Returning the raw `lstart` text keeps equality but makes the owner file depend on the host date format and locale; a numeric epoch is smaller and lets the tests check a real timestamp.
- A native binding would violate the plugin's Node-builtins constraint; spawning `ps` is the portable route.

Keeping the Linux value unchanged means owner files written before the upgrade stay valid, so no lock is misjudged stale by a code upgrade.

### Inject both sources

`processStartTime(pid, { readStat, runPs })` takes the two sources as options and defaults them to the real implementations. Tests pass a stat reader that throws `ENOENT` and a `ps` runner that returns a fixed sample, so the darwin branch and the exact `ps` arguments and environment are covered on Linux. This follows the injectable-platform pattern in `scripts/run-signal.mjs`.

### Degrade to the age rule

When neither source yields a numeric value, the function returns `null`. `isStaleRunLockOwner` applies the ten-minute age rule when the comparison is unavailable; `releaseRunLock` skips the release when the stored and current values differ, and the next run reclaims the lock once the owner PID is gone. A host without `ps`, a future output change or a transient spawn failure therefore removes the comparison and leaves the ten-minute age rule: a legitimate owner can lose its lock to a second run once the lock is ten minutes old, and an owner that records no identity is reclaimed after the same age. The fallback keeps a broken host from blocking forever; it does not preserve the start-time guarantee, and the tests pin only the `null` return from the reader.

### Tests pick a foreign platform

The toolchain test writes a record for the host platform and must read it as stale. Asserting the literal `darwin` only tested "darwin differs from linux", so on macOS it tested nothing. The test now uses `process.platform === 'darwin' ? 'linux' : 'darwin'`, which asserts the requirement "a changed platform makes the record stale" on either host. This is test-only; `lib/toolchain-record.js` is unchanged.

### The Linux-only assertion stays Linux-only

Comparing the value with field 22 and proving it is not field 24 are properties of `/proc`. On darwin the same test asserts stability, numeric shape and a start time within the last day; the parsing itself is covered by the injected sample. A skipped test would hide the case, so the test branches instead of skipping.

## Risks / Trade-offs

- A future macOS changes the `lstart` layout → `Date.parse` returns `NaN`, the function returns `null` and the age rule applies. The malformed-line test pins the null path, but a fixed sample cannot detect a changed real layout; only the manual macOS rerun guards that.
- Second precision on macOS → a PID reused inside the same second yields the recorded value, reads as the live owner, and the run is refused until an operator removes `run.lock`; the age rule never runs because the comparison matches. The window is one second, and the accepted consequence is a refused run, not a bounded wait.
- One `ps` spawn on every lock operation on macOS, roughly ten milliseconds → only on the lock path, not per reviewed pull request. Accepted.
- A `ps` failure while a legitimate owner holds the lock → the owner's remaining lifetime is not compared, so a lock older than ten minutes is reclaimed and a second run starts beside the live one. The alternative, refusing forever on a broken host, is worse for an unattended schedule. Accepted.
- A wall-clock step between the owner write and a later read can change the parsed `lstart` epoch for the same process → the comparison reports a difference and reclaims a live lock, or reports a match for a dead one until the age rule. Accepted.
- Existing owner files written on macOS carry `pidStart: null` → they keep the age fallback until released. No migration needed.

## Migration Plan

No data migration. Deploying one commit changes nothing on Linux and starts recording a numeric start time on macOS at the next lock acquisition. Rolling back is reverting the commits; a lock file is removed by release or by the age rule either way.

## Open Questions

None.
