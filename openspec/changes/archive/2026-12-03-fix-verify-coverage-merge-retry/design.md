# Design

## Context

`npm run verify` runs `node scripts/coverage.mjs --check`. That entrypoint spawns `scripts/run-tests.mjs all -- --test-concurrency=8` with `stdio: 'inherit'`, and when the child exits nonzero it returns that status without evaluating the gate. The child spawns `node --test --experimental-test-coverage`. Node's runner creates a `node-coverage-*/` temporary directory, lets every process that inherits `NODE_V8_COVERAGE` write a `coverage-<pid>-<ms>-<thread>.json` there, and merges it at the end of the run. `lib/internal/test_runner/coverage.js` throws `ERR_OPERATION_FAILED: coverage file is empty: <path>` for a zero-byte file, and `lib/internal/test_runner/harness.js` turns that into a diagnostic plus exit code 1 after the tests already passed. The same `cleanup()` that follows the failed summary copies every file from that temporary directory into `NODE_V8_COVERAGE` when it was set, and then deletes the temporary directory; today the entrypoint sets nothing there, so the empty file and the pid in its name disappear with it.

## Goals / Non-Goals

**Goals**

- A run that passed every test and failed only while reporting coverage produces one automatic rerun before the gate, and at most one.
- The retry rule is a pure function with unit tests, so the boundary is testable without running the suite.
- A qualifying failure leaves the V8 coverage files on disk and prints their directory.
- The classifier is a coverage-stamp input, so a commit that changes the retry rule cannot reuse an older stamp.
- The command's output contract does not change: stdout and stderr still stream as the reporter writes them.

**Non-Goals**

- Changing the gate: it still consumes one lcov and never spawns a test process.
- Changing the test harness's `SIGTERM`/`SIGKILL` sites. The writer of the empty file is still unknown, and a teardown change would be a guess with no measurable effect; the preserved files are the evidence that decides whether such a change is justified later.
- Changing the Node pin, the test-file concurrency or the CI workflow.

## Decisions

### The rerun lives in the verification entrypoint, not in the gate

The gate keeps its contract: it reads the lcov of a completed run and never spawns a test process. The entrypoint may repeat the run, and only before the gate. This keeps the documented separation ("gate consumes an existing run") intact and confines the exception to the command that CI and the pre-push hook actually call.

### Detection needs the child's output, so the child gets a tee

The exit code cannot distinguish a failing test from a coverage-report failure: Node exits 1 for both, and no distinct code or signal exists. Three signals decide it, and all of them arrive on stdout through the reporter configured in `scripts/run-tests.mjs`:

- `ℹ Warning: Could not report code coverage.` — the runner's own diagnostic when it cannot build the report (`lib/internal/test_runner/harness.js`, `collectCoverage()`).
- `coverage file is empty` — the text that diagnostic carries for a zero-byte file (`lib/internal/test_runner/coverage.js`, `readCoverageFile()`).
- a last run-level `fail` counter of zero — the counters are `test:diagnostic` events rendered as `ℹ <message>`; the run prints its own counters after everything else, so the final one is the run's verdict.

The entrypoint therefore spawns the child with `stdio: ['inherit', 'pipe', 'pipe']`, writes every chunk through to the matching parent stream unchanged, and keeps a bounded copy of the tail (128 KiB) for the classifier. Both markers arrive on stdout, so the decisive evidence does not depend on cross-stream ordering.

Alternative considered: scan the attempt's coverage directory for a zero-byte file instead of reading output. That proves the merge failed but says nothing about whether a test also failed, so it cannot separate "retry" from "report". The directory scan is still used, but only to decide whether the files are worth keeping.

### The classifier is a pure function with pinned literals

`scripts/coverage-run-retry.mjs` exports `createTailBuffer(limit)`, `isCoverageReportFailure({ status, signal, tail })`, `preservedAttemptDirectory(root, attempt)` and `emptyCoverageFiles(directory)`. The predicate requires `status !== 0`, `signal === null`, the warning line, the empty-coverage text and a final `fail` counter of zero. Escape sequences are stripped before matching, so a colorized log (`FORCE_COLOR`) classifies the same way; anchoring on the last counter keeps a summary that an earlier test echoed into the same stream from standing in for the run's own verdict. The literals are pinned in the module, named with the Node source they come from, and covered by unit tests.

Alternative considered: ask Node for a JUnit report and parse the XML. The reporter flush order on a coverage failure is not part of Node's contract, and it adds a third reporter to a run that already has two.

### The entrypoint owns `NODE_V8_COVERAGE`, one directory per attempt

Node's `cleanup()` copies the attempt's coverage files into `NODE_V8_COVERAGE` before deleting its temporary directory, even when the summary threw. The entrypoint therefore sets `NODE_V8_COVERAGE` to `.coverage/v8-<attempt>` (absolute, one per attempt) in the child environment. This changes nothing about the report: the runner still merges its own temporary directory. After the child exits, the entrypoint scans the attempt's directory for a zero-byte `coverage-*.json`; when it finds one it keeps the directory and prints it, because the file name carries the writer's pid and the timestamp. When no empty file exists, it removes the directory, so a passing attempt leaves no copy of the run's coverage behind.

The first attempt's directory is kept, not cleared, when the second attempt starts, so a second failure still leaves both attempts readable. Nothing else in `.coverage/` survives the rerun: the lcov of a failed attempt is removed before the repeat, because the gate must read only the successful attempt.

### One rerun, and the stamp decision moves to the final outcome

The entrypoint runs the suite, classifies a failure, and reruns at most once. Stamp handling moves after the loop: a final failure clears the stamp once, and a passing gate writes it once. Nothing is written or cleared between attempts.

### The classifier joins the stamp fingerprint

`scripts/coverage-stamp.mjs` fingerprints the scripts that decide a verdict. The new module decides whether a run repeats, so it is added to `STAMP_INPUTS` and to the pinned lists in `test/coverage-stamp.test.mjs` and the entrypoint fixture in `test/coverage-gate.test.mjs`; without it a commit that edits only the classifier would keep an older stamp reusable.

## Risks / Trade-offs

- Piping stops the child from seeing a TTY, so the spec reporter emits no colors when a person runs `npm run verify` interactively → the log stays readable and CI already sees a pipe; the previous `inherit` only added color in a terminal, and `FORCE_COLOR` can restore it when needed.
- The 128 KiB tail is a heuristic; a verbose failing run can push the summary out of the buffer → the retry then does not fire and the run fails as today, which is the safe direction.
- The markers are Node-internal text → unit tests pin the literals, so a Node release that rewords them fails a test instead of silently disabling the retry.
- A qualifying rerun doubles the suite duration, about 27 seconds locally and about 2.5 minutes in CI → the rerun is rare and the job timeout leaves room for it.
- A preserved file names a process that has already exited → the pid and timestamp still bound the writer's start time and let the next occurrence be matched against the test timeline; identifying it may still need the neighbouring files, which the preserved directory keeps.

## Migration Plan

No migration. The behavior is additive: a run that never fails at the coverage report takes the same path as before, one attempt, and the gate and stamp behave as today. The preserved directory lives under the ignored `.coverage/` path.

## Open Questions

None.
