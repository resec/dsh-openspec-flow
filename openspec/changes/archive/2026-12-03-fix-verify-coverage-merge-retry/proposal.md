# Proposal

## Why

The `verify` CI job fails about 0.4% of runs (7 of 1597 runs between 2026-11-26 and 2026-12-03) while every test passes. Node's test runner merges V8 coverage at the end of the run, reads a zero-byte `coverage-<pid>-<ms>-<thread>.json`, throws `ERR_OPERATION_FAILED: coverage file is empty`, and exits 1 from a run that already reported `fail 0`. Node tracks the same path as flaky upstream, and the merge rejects the empty file by design, so a rerun is the only local remedy. Node's own `cleanup()` copies the coverage files into `NODE_V8_COVERAGE` and then deletes its temporary directory, and the entrypoint sets nothing there, so the empty file and the pid in its name are gone before anyone can inspect them.

## What Changes

- Rerun the instrumented suite at most once when a run fails only while reporting coverage: the process exited nonzero, its output carries `coverage file is empty`, and its summary reports `fail 0`. Any failing test or any other nonzero exit stops at the first run.
- Move the decision into a pure classifier so the rule is unit-testable without spawning a test process, and keep the last part of the child output in a bounded buffer for it to read.
- Pass the child's output through unchanged: the command keeps streaming stdout and stderr as it does today, and the classifier only reads a copy of the tail.
- Point each coverage attempt's `NODE_V8_COVERAGE` at a directory the entrypoint owns, so Node's cleanup keeps the attempt's coverage files, including a zero-byte one; keep and print that directory when the attempt failed on an empty file, and remove it when the attempt left none.
- Add the classifier to the coverage stamp's fingerprint, so a commit that changes the retry rule cannot reuse a stamp written before it.
- State the boundary in the specs that promise exactly one instrumented run, and update the documents that repeat that promise.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `coverage-gate`: the single-pass requirement gains the rerun boundary, the report-and-fail requirement states that a failing test is not retried, the stamp requirement states the retried-pass outcome, and the fingerprint requirement covers the classifier.
- `development-workflow`: the verification requirement changes from one instrumented run to one run repeated at most once under the coverage-report boundary.

## Impact

- `scripts/coverage.mjs`: pipe the run's output through a tee, classify a failure, rerun once, own `NODE_V8_COVERAGE`, and decide the stamp on the final outcome.
- `scripts/coverage-run-retry.mjs` (new): the classifier, the bounded tail buffer and the preserved-attempt directory.
- `scripts/coverage-stamp.mjs`: add the classifier to `STAMP_INPUTS`.
- `test/coverage-run-retry.test.mjs` (new), `test/coverage-gate.test.mjs`, `test/coverage-stamp.test.mjs`: regression coverage for the retry branches, the preserved attempt and the fingerprint list.
- `README.md`, `AGENTS.md`, `CONTRIBUTING.md`: the passages that promise one instrumented run.
- No plugin runtime, tool surface, packaged skill, bundle or dependency change.
