# coverage-gate Delta

## MODIFIED Requirements

### Requirement: Runtime preflight for tests and coverage

Test and coverage commands SHALL start only when the `node` process running them has the major version and a concrete version satisfying the `engines.node` range recorded in `project-invariants`, including the caret and alternative forms that range may declare. The check SHALL fail before any test starts and SHALL NOT invoke fnm, nvm, volta, or any other version manager.

#### Scenario: Primary runtime is accepted

- **WHEN** the command runs on a release with the registry's major version that satisfies its `engines.node` bound
- **THEN** the preflight passes and the test suite starts

#### Scenario: Non-primary major is rejected

- **WHEN** the command runs on a release whose major differs from the registry's
- **THEN** the preflight prints the current version and the required major
- **AND** exits nonzero before any test starts

#### Scenario: Below the declared range is rejected

- **WHEN** the command runs on a release of the registry's major that is below its `engines.node` bound
- **THEN** the preflight rejects the runtime and no test starts

#### Scenario: A caret alternative is evaluated

- **WHEN** the registry declares a caret range with a second alternative
- **THEN** the preflight accepts the range's first floor and rejects the release immediately below it on the primary major

#### Scenario: Unparsable range syntax fails closed

- **WHEN** the declared `engines.node` uses a comparator the preflight does not implement
- **THEN** the preflight reports the unsupported comparator and starts no test
- **AND** it does not fall back to accepting the runtime

#### Scenario: No version manager is required

- **WHEN** only a `node` executable is on PATH and no fnm, nvm, or volta is installed
- **THEN** the preflight still runs and accepts a runtime that satisfies the registry
