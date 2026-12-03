# Spec Delta

## MODIFIED Requirements

### Requirement: Single-pass coverage collection

When coverage recording is enabled, the test command SHALL collect lcov during the same test execution that produces the test results. The gate SHALL consume that lcov and SHALL NOT run the test suites again. The verification entrypoint MAY repeat the instrumented run at most once, before the gate, and only when the first run passed every test and failed while reporting coverage; a repeat SHALL clear the recorded lcov first.

#### Scenario: Coverage is enabled

- **WHEN** `COVERAGE=1` is set and the test command runs
- **THEN** the same run writes the scope lcov file and prints one test summary

#### Scenario: Coverage is disabled

- **WHEN** `COVERAGE` is unset and the test command runs
- **THEN** no lcov file is written

#### Scenario: Gate consumes an existing run

- **WHEN** the coverage gate evaluates a completed instrumented run
- **THEN** it reads the recorded lcov and does not spawn a test process again

#### Scenario: Coverage report fails after a complete pass

- **WHEN** the instrumented run reports no failing test and exits nonzero with an empty coverage file
- **THEN** the entrypoint clears the recorded lcov and runs the suite once more
- **AND** the gate evaluates the repeated run's lcov
- **AND** a repeated run with the same failure is reported without a third run

### Requirement: Report and enforce modes

The gate SHALL support a report mode that prints coverage violations without failing and an enforce mode that fails on them. Preflight, missing-lcov, invalid-baseline, and test failures SHALL remain nonzero in both modes. An absent or Node-invalid `coverage.baseline.json` counts as an invalid baseline, except when the run updates the baseline. An unparsable baseline is not classified this way: it aborts both modes, so regenerating starts by removing the file.

#### Scenario: Report mode

- **WHEN** a scope misses a floor while the gate runs in report mode
- **THEN** the violation is printed and the command exits zero

#### Scenario: Enforce mode

- **WHEN** a scope misses a floor while the gate runs in enforce mode
- **THEN** the command exits nonzero

#### Scenario: Tests fail

- **WHEN** the instrumented test run fails a test
- **THEN** the command returns the test failure and does not evaluate coverage
- **AND** the run is not repeated

#### Scenario: A missing or Node-invalid baseline fails both modes

- **WHEN** the gate runs in report mode and `coverage.baseline.json` is absent or records a Node version that fails validation
- **THEN** the command exits nonzero instead of printing a clean report
- **AND** a run that updates the baseline still tolerates the absent or Node-invalid baseline, though the baseline ratchet can still refuse a lowering

### Requirement: Coverage stamp on a passing enforce run

After an enforce-mode verification run passes, the entrypoint SHALL write a stamp to `.cache/coverage-stamp.json` under the repository root. The file SHALL be ignored by version control. The stamp SHALL be written only when the effective mode is enforce, the invocation does not update the baseline, the gate reports no violation, and the working tree is clean apart from uncommitted paths under `openspec/changes/`, which do not take part in a coverage verdict.

#### Scenario: A passing enforce run on a clean tree writes the stamp

- **WHEN** `npm run verify` completes with no violation and the working tree is clean
- **THEN** `.cache/coverage-stamp.json` records the Node version, the checked commit, the resolved merge base and the input fingerprint
- **AND** `git status` stays clean

#### Scenario: A gate violation clears the stamp

- **WHEN** an enforce run on a clean tree reports a coverage violation
- **THEN** the stamp is deleted, so the next check runs verification

#### Scenario: A suite failure clears the stamp

- **WHEN** the instrumented suite fails a test before the gate evaluates coverage, in enforce mode and on a clean tree
- **THEN** the stamp is deleted once, after the final attempt, so the next check runs verification

#### Scenario: A retried pass writes the stamp

- **WHEN** the first attempt fails while reporting coverage and the repeated attempt reports no violation on a clean tree
- **THEN** the stamp records the repeated attempt's outcome
- **AND** nothing is written or cleared between the two attempts

#### Scenario: Both attempts fail at the coverage report

- **WHEN** both attempts fail while reporting coverage, in enforce mode and on a clean tree
- **THEN** the stamp is deleted once, after the second attempt

#### Scenario: A gate error clears the stamp

- **WHEN** the evaluation throws because lcov or the baseline is unusable, in enforce mode and on a clean tree
- **THEN** the stamp is deleted, so the next check runs verification

#### Scenario: A preflight failure keeps the stamp

- **WHEN** the run stops before evaluation - a wrong Node version, an unknown argument, or a missing `--reason` - in enforce mode
- **THEN** the stamp is left untouched, because the failure says nothing about the committed inputs

#### Scenario: A dirty tree keeps the stamp

- **WHEN** an enforce run fails while `git status --porcelain` reports an entry outside `openspec/changes/`
- **THEN** the clear is refused and the existing stamp is left untouched

#### Scenario: A baseline update does not write the stamp

- **WHEN** the entrypoint runs with `--update-baseline`
- **THEN** the baseline is written and no stamp is written or cleared, even when the invocation reports no violation

#### Scenario: A report run does not write the stamp

- **WHEN** the entrypoint runs in report mode
- **THEN** it prints the report and writes no stamp

### Requirement: Coverage stamp fingerprint covers the verdict inputs

The stamp's fingerprint SHALL cover `lib/`, `test/`, `index.js`, `client.js`, `reviewer.js`, `package.json`, `package-lock.json`, `coverage.config.json`, `coverage.baseline.json`, and the gate, suite and pre-push scripts `coverage.mjs`, `coverage-gate.mjs`, `coverage-stamp.mjs`, `coverage-run-retry.mjs`, `run-tests.mjs`, `test-env.mjs`, `node-version.mjs` and `check-pre-push.mjs` under `scripts/`, read from the committed tree. A missing path SHALL make the fingerprint unverifiable.

#### Scenario: A path set is fingerprinted

- **WHEN** the stamp is written or checked
- **THEN** the fingerprint covers every listed path or reports the missing one
- **AND** two commits with byte-identical listed inputs yield the same fingerprint even when their other paths differ

#### Scenario: A baseline-only change invalidates the stamp

- **WHEN** only `coverage.baseline.json` differs from the stamped commit
- **THEN** the fingerprint differs and the stamp is not reused

#### Scenario: A gate-script change invalidates the stamp

- **WHEN** only a listed script under `scripts/` differs from the stamped commit
- **THEN** the fingerprint differs and the stamp is not reused

#### Scenario: A classifier change invalidates the stamp

- **WHEN** only `scripts/coverage-run-retry.mjs` differs from the stamped commit
- **THEN** the fingerprint differs and the stamp is not reused

#### Scenario: A missing input refuses verification

- **WHEN** a listed path cannot be read from the committed tree
- **THEN** the check reports it and does not reuse the stamp

#### Scenario: A test-environment change invalidates the stamp

- **WHEN** only `scripts/test-env.mjs` differs from the stamped commit
- **THEN** the fingerprint differs and the stamp is not reused

#### Scenario: A module the suite loads invalidates the stamp

- **WHEN** only `client.js`, `reviewer.js` or `scripts/check-pre-push.mjs` differs from the stamped commit
- **THEN** the fingerprint differs and the stamp is not reused

## ADDED Requirements

### Requirement: A failed coverage attempt keeps its V8 coverage files

When a coverage attempt exits nonzero and left a zero-byte V8 coverage file, the entrypoint SHALL keep that attempt's coverage files under the ignored coverage directory and SHALL print the path; an attempt that leaves no empty file SHALL remove them. The kept files SHALL stay readable as evidence of the process that wrote an empty file.

#### Scenario: A failed attempt is kept

- **WHEN** a coverage attempt exits nonzero and left a zero-byte coverage file
- **THEN** the entrypoint keeps the attempt's V8 coverage files under the repository's `.coverage/` directory
- **AND** it prints that directory

#### Scenario: A clean attempt leaves nothing

- **WHEN** a coverage attempt exits without leaving an empty coverage file
- **THEN** the entrypoint removes the attempt's V8 coverage files
