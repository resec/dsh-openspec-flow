# Spec Delta

## MODIFIED Requirements

### Requirement: Verification gates a change

The repository SHALL require strict OpenSpec validation and one verification command before a change is considered complete. That command SHALL run the plugin test suite and the coverage gate in one instrumented run, so a separate plain test pass is never required; it MAY repeat that run at most once, and only when the run passed every test and failed while reporting coverage. Strict validation SHALL treat every warning as a failure.

#### Scenario: A change is finished

- **WHEN** every task is checked
- **THEN** `openspec_inspect` with `action: "validate"` and `strict: true` passes
- **AND** `npm run verify` passes on Node 24
- **AND** its output carries both the test summary and the coverage verdict

#### Scenario: The instrumented run fails a test

- **WHEN** a test fails during the verification run
- **THEN** `npm run verify` exits nonzero before the coverage gate is evaluated
- **AND** the run is not repeated

#### Scenario: The coverage report fails after every test passes

- **WHEN** the instrumented run reports no failing test and exits nonzero with an empty coverage file
- **THEN** the command repeats the run once and reports the repeated run's outcome
- **AND** a repeated run with the same failure is reported without a third run

#### Scenario: A validation warning is present

- **WHEN** the change or a main spec reports a warning
- **THEN** strict validation fails and the change is not complete
