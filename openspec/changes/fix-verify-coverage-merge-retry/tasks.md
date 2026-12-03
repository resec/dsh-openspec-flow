# Tasks

## 1. Classify a coverage-report failure

- [ ] 1.1 Add `scripts/coverage-run-retry.mjs` with `createTailBuffer(limit)`, `isCoverageReportFailure({ status, signal, tail })`, `preservedAttemptDirectory(root, attempt)` and `emptyCoverageFiles(directory)`, naming the Node source of each pinned marker; verify the module imports cleanly with `node -e "import('./scripts/coverage-run-retry.mjs')"`.
- [ ] 1.2 Add `test/coverage-run-retry.test.mjs` covering both markers with a nonzero status, a failing-test tail, a tail without the summary, a signal-terminated run, a reworded warning, the tail bound, the per-attempt directory path and the empty-file filter; verify with `node --test test/coverage-run-retry.test.mjs`.

## 2. Rerun the instrumented suite once

- [ ] 2.1 In `scripts/coverage.mjs`, spawn the run with piped stdout and stderr, write every chunk through to the parent stream, and keep the bounded tail; verify with `node --test test/coverage-gate.test.mjs`.
- [ ] 2.2 Rerun at most once on the classifier's verdict, removing the failed attempt's lcov before the repeat, and decide the coverage stamp only on the final outcome; verify with `node --test test/coverage-gate.test.mjs`.
- [ ] 2.3 Extend the entrypoint fixture in `test/coverage-gate.test.mjs` with modes for "coverage-report failure then pass", "coverage-report failure twice" and "test failure", asserting one rerun, no third run and no rerun for a test failure; verify with `node --test test/coverage-gate.test.mjs`.
- [ ] 2.4 Update the passages that promise one instrumented run in `AGENTS.md`, `CONTRIBUTING.md` and `README.md`, and verify with `grep -n "single instrumented run\|runs the suite once\|一次运行" AGENTS.md CONTRIBUTING.md README.md`.

## 3. Keep a failed attempt's V8 coverage files

- [ ] 3.1 In `scripts/coverage.mjs`, set the attempt's `NODE_V8_COVERAGE` to an absolute `.coverage/v8-<attempt>` path, keep and print that directory when the attempt left a zero-byte coverage file, and remove it otherwise; verify with `node --test test/coverage-gate.test.mjs`.
- [ ] 3.2 Add entrypoint tests for the kept directory with an empty coverage file, the removed directory without one, and the first attempt surviving a second attempt; verify with `node --test test/coverage-gate.test.mjs`.

## 4. Fingerprint the classifier

- [ ] 4.1 Add `scripts/coverage-run-retry.mjs` to `STAMP_INPUTS` in `scripts/coverage-stamp.mjs`, to the pinned list in `test/coverage-stamp.test.mjs` and to the fixture script list in `test/coverage-gate.test.mjs`; verify with `node --test test/coverage-stamp.test.mjs test/coverage-gate.test.mjs`.

## 5. Integration checks

- [ ] 5.1 Run `npm run verify` on Node 24 and confirm the output carries both the test summary and the coverage verdict.
- [ ] 5.2 Run `openspec_inspect` with `action: "validate"` and `strict: true`.

## Workflow follow-up

- Archive the change only when the user asks, after the apply review is ready.
