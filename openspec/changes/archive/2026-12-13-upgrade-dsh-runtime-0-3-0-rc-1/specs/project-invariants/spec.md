# project-invariants Delta

## MODIFIED Requirements

### Requirement: Runtime baseline

The repository SHALL run its tests and coverage on Node major 24 and declare `engines.node` as `^24.22.3 || >=26.13.1` in `package.json`, matching the range declared by the pinned DSH runtime.

#### Scenario: The runtime is preflight-checked

- **WHEN** the test or coverage entrypoint checks the running Node version
- **THEN** it accepts only major 24 and a concrete version satisfying `^24.22.3 || >=26.13.1`

#### Scenario: The DSH runtime is upgraded

- **WHEN** the pinned DSH version declares a different `engines.node` range
- **THEN** this requirement and `package.json` change in the same change

#### Scenario: The declared range lists two supported lines

- **WHEN** the pinned DSH runtime declares a range with alternatives rather than one lower bound
- **THEN** the repository declares the same range
- **AND** the primary major stays the first line the range declares

### Requirement: pnpm pin follows the DSH target
The repository SHALL pin pnpm to the exact version the target DSH release declares in its source `packageManager`, currently `11.28.5` for DSH 0.3.0-rc.1. The pin SHALL be defined once in the toolchain module and read by every consumer. A DSH upgrade SHALL re-read the target tag's declaration and move the pin in the same change.

#### Scenario: A consumer needs the pnpm version
- **WHEN** bootstrap, the lab or CI selects a pnpm version
- **THEN** it reads the pin instead of a second literal

#### Scenario: A DSH upgrade moves the pin
- **WHEN** the target DSH tag declares a different pnpm version
- **THEN** the pin, the CI workflow, the lab documentation and the upgrade procedure move together

#### Scenario: The published package omits the declaration
- **WHEN** the installed DSH package declares no pnpm version
- **THEN** the repository pin remains the source
- **AND** bootstrap does not fetch the declaration at runtime

#### Scenario: A consumer drifts from the pin
- **WHEN** a consumer names a pnpm version other than the pin
- **THEN** its test fails and reports both versions
