# lab-harness Specification

## Purpose
An isolated, repeatable DSH environment for driving the packaged plugin and verifying its behavior without touching the development host.

## Requirements

### Requirement: The lab isolates every run

Each lab run SHALL create a temporary DSH home and agents home under its run directory, resolve the DSH version from the plugin's `engines.dsh`, and SHALL NOT modify the default `~/.dsh` profile, configuration or sessions. A version mismatch SHALL fail before the plugin runs.

#### Scenario: A headless run uses its own home

- **WHEN** a headless lab run starts
- **THEN** `DSH_HOME` and `DSH_AGENTS_HOME` point under that run's directory
- **AND** the run's profile and sessions are created there

#### Scenario: The host stays unchanged

- **WHEN** a lab run finishes
- **THEN** the development host's profile and credential files have the same hashes as before the run

#### Scenario: A version mismatch is refused

- **WHEN** the installed DSH version differs from the plugin's `engines.dsh`
- **THEN** the run fails before installing or driving the plugin
- **AND** the error names both versions

### Requirement: The lab caches the pinned DSH by version

The lab SHALL install `@deepseek-ai/dsh` at the plugin's `engines.dsh` version from npm into a cache keyed by version, Node major, platform and architecture, SHALL verify the installed entry and version before reuse, and SHALL support `--fresh-dsh` and `--offline`.

#### Scenario: A cache hit reuses the install

- **WHEN** the matching DSH cache entry exists and verifies
- **THEN** the run does not download DSH again
- **AND** the report records the cache key and a cache hit

#### Scenario: A fresh run installs temporarily

- **WHEN** `--fresh-dsh` is passed
- **THEN** the run installs a temporary DSH and does not reuse the cache
- **AND** the report records the fresh source

#### Scenario: Offline without a cache entry fails

- **WHEN** `--offline` is passed and the required cached DSH or package dependency is absent
- **THEN** the run fails without accessing a registry
- **AND** the error names the missing cache entry

#### Scenario: Fresh and offline are exclusive

- **WHEN** `--fresh-dsh` and `--offline` are passed together
- **THEN** the run fails before downloading anything

### Requirement: The lab installs the package under test every run

Every run SHALL install the plugin tarball into the isolated profile with the DSH plugin command, verify the profile's bundle selection and composed configuration, and record the tarball's version and sha512. A pre-push run SHALL pack the working tree and record whether it was dirty.

#### Scenario: The package installs and composes

- **WHEN** a run installs the plugin tarball
- **THEN** the profile's bundle list and `--dump-config` output contain the plugin row
- **AND** the report records the tarball version and sha512

#### Scenario: A dirty working tree is recorded

- **WHEN** a pre-push run packs a working tree with uncommitted files
- **THEN** the report records the dirty paths and the current `HEAD`
- **AND** the run does not fail only because the tree is dirty

#### Scenario: A missing bundle is refused

- **WHEN** the installed tarball does not add its bundle to the profile
- **THEN** the run fails before driving a surface
- **AND** the error names the missing bundle

### Requirement: The lab drives headless and Web GUI surfaces

The lab SHALL drive `dsh --profile <name> --json` and parse its events, SHALL launch the isolated web profile on an OS-assigned port, SHALL open it with Playwright, and SHALL call the review channel over HTTP with the startup token and cookie.

#### Scenario: Headless events are parsed

- **WHEN** a headless run completes
- **THEN** the lab exposes the session, tool call, tool result, final and error events
- **AND** the report records the exit status and final reason

#### Scenario: The Web GUI opens

- **WHEN** a web scenario opens the startup URL
- **THEN** the page loads without an uncaught page error
- **AND** the driver waits until the body carries text and the client boot screen is gone, so the page a scenario reads is the mounted application
- **AND** a boot screen still shown at the deadline fails the run with the uncaught page error recorded before the deadline when there is one, and otherwise with that screen's text
- **AND** a page that went away before the deadline, or an empty body, is named as such
- **AND** the report keeps a screenshot of the mounted application

#### Scenario: The review channel answers

- **WHEN** a web scenario posts a client-request envelope to the review channel
- **THEN** the response carries the endpoint result
- **AND** the request uses the cookie obtained from the startup URL

#### Scenario: Onboarding is dismissed

- **WHEN** the page shows the preview notice or the get-started dialog
- **THEN** the web driver dismisses it before the scenario reads the page
- **AND** it dismisses the notice after the application shell has mounted, so the notice is not opened again behind the dismissal

#### Scenario: A workspace is selected

- **WHEN** the page asks for a workspace
- **THEN** the web driver selects the scenario's project directory
- **AND** the page shows that workspace before the scenario sends a message

### Requirement: The mock model is the default

Scenarios SHALL use a local OpenAI-compatible mock provider by default, supporting streamed and non-streamed replies. A real model SHALL require an explicit `--include-real-model` and SHALL be refused in pre-push, CI or a non-interactive run.

#### Scenario: A scenario runs against the mock

- **WHEN** a scenario does not opt into a real model
- **THEN** its DSH profile points the default model at the local mock
- **AND** the reply comes from the mock

#### Scenario: A real model is manual

- **WHEN** a developer passes `--include-real-model` in an interactive local run
- **THEN** the scenario may use the configured real model
- **AND** the report records the model source

#### Scenario: The gate never uses a real model

- **WHEN** `npm run test:lab -- --mock-only` runs in pre-push
- **THEN** scenarios declared for a real model are skipped
- **AND** the report lists them as skipped

### Requirement: Reusable scenarios and POCs have fixed locations

Reusable scenarios SHALL live under `test/lab/**/*.scenario.mjs` and SHALL NOT be collected by the plain test entrypoint or the affected-test selector. One-off POCs SHALL live under `.cache/lab/experiments/` and SHALL NOT be scanned by the pre-push gate.

#### Scenario: Plain tests exclude lab scenarios

- **WHEN** `npm test` runs
- **THEN** it does not start a lab scenario
- **AND** it only collects the top-level `test/*.test.mjs` files

#### Scenario: The lab runner runs scenarios

- **WHEN** `npm run test:lab` runs
- **THEN** it discovers the scenarios under `test/lab/`
- **AND** it does not discover POCs under `.cache/lab/experiments/`

#### Scenario: A POC is not gated

- **WHEN** a pre-push run starts
- **THEN** it ignores every file under `.cache/lab/experiments/`

### Requirement: The doctor preflight reports missing prerequisites

The lab SHALL provide a doctor command that reuses the repository's runtime preflight and checks pnpm, the DSH cache state, the Playwright browser binary, browser shared libraries, a CJK font and free disk. The pnpm check SHALL use the current worktree's recorded pnpm when a current record exists, else `PATH`, and SHALL require the pinned version. An absent DSH cache entry SHALL be reported as will-install, not as a failure; every other missing prerequisite SHALL fail with a correction.

#### Scenario: All prerequisites are present

- **WHEN** `npm run lab -- doctor` runs on a prepared machine
- **THEN** it reports every check and exits zero

#### Scenario: pnpm is missing

- **WHEN** no record exists and the `pnpm` executable is absent from `PATH`
- **THEN** the doctor exits nonzero
- **AND** it names the pinned pnpm version and a correction that prepares it

#### Scenario: A recorded pnpm is used

- **WHEN** the current worktree's record is current
- **THEN** the doctor checks the recorded pnpm and its version
- **AND** it does not require pnpm on `PATH`

#### Scenario: A recorded pnpm is missing

- **WHEN** the record exists but its pnpm path is missing
- **THEN** the doctor exits nonzero
- **AND** it names a new deps-only preparation instead of a global install

#### Scenario: The first run has no DSH cache

- **WHEN** the DSH cache has no entry for the pinned version
- **THEN** the doctor reports that the run will install DSH
- **AND** it does not fail for the missing cache entry

#### Scenario: An unsupported runtime is rejected

- **WHEN** the running Node version fails the repository's runtime preflight
- **THEN** the doctor exits nonzero before any DSH process starts
- **AND** it references the runtime baseline instead of restating a major version

#### Scenario: The browser binary is missing

- **WHEN** the Playwright browser executable is absent from the lab browser path
- **THEN** the doctor exits nonzero
- **AND** it names the install command with the resolved browser path: an explicit `PLAYWRIGHT_BROWSERS_PATH`, the current record's browser path, or the Playwright-version bucket

#### Scenario: A CJK font is missing

- **WHEN** the font check finds no CJK font
- **THEN** the doctor exits nonzero
- **AND** it names a font package or the `FONTCONFIG_FILE` override

#### Scenario: A browser library is missing

- **WHEN** the browser library check fails
- **THEN** the doctor exits nonzero
- **AND** it names the missing library and an install command

### Requirement: Reports and artifacts are evidence

Each run SHALL write a machine-readable report and keep the composed configuration, headless events, session logs, cards, screenshots and command logs unless `--cleanup` is requested. A failing run SHALL keep its full run directory. The report SHALL NOT contain tokens, cookies or API keys.

#### Scenario: A passing run writes a report

- **WHEN** a scenario passes without `--cleanup`
- **THEN** the report records the versions, checks, evidence paths and a success verdict
- **AND** the report and evidence are kept

#### Scenario: A passing run keeps its home

- **WHEN** a scenario passes with `--keep`
- **THEN** the run's isolated home, profile and project remain on disk

#### Scenario: A failing run keeps the scene

- **WHEN** a scenario fails
- **THEN** the full run directory and its artifacts remain
- **AND** the report records the failing check and the evidence path

#### Scenario: Secrets stay out of the report

- **WHEN** a web run obtains a cookie or a mock key
- **THEN** the report contains neither value

### Requirement: Playwright is development-only

The lab SHALL declare Playwright as a development dependency. The plugin runtime SHALL continue to import only Node built-ins and relative modules, and the published tarball SHALL NOT carry the harness or Playwright.

#### Scenario: The runtime stays built-in

- **WHEN** the runtime import check runs
- **THEN** it finds no `@deepseek-ai/*` import or dependency
- **AND** it finds no Playwright import in the plugin runtime

#### Scenario: The package excludes the harness

- **WHEN** the release tarball is inspected
- **THEN** it contains no `scripts/lab/`, `test/lab/` or Playwright files

### Requirement: A profile initialization failure carries both ends of the output

When the lab cannot initialize an isolated profile, the reported failure SHALL carry the beginning of the command output, where the cause appears, as well as its end, after dropping leading and trailing whitespace. The retained text SHALL NOT exceed the budget plus the marker, a summary SHALL only be used when it shortens the output, and a marker SHALL show where the middle was omitted.

#### Scenario: An over-long output keeps its first line

- **WHEN** a profile initialization fails and the command output exceeds the budget
- **THEN** the reported failure carries the first line of that output
- **AND** it carries the last part of that output
- **AND** it carries a marker where the middle was omitted

#### Scenario: An output within the budget arrives whole

- **WHEN** a profile initialization fails and the command output fits within the budget
- **THEN** the reported failure carries that output without a marker
- **AND** surrounding whitespace is dropped from it

#### Scenario: An output the summary would not shorten arrives whole

- **WHEN** the output exceeds the budget by less than the marker costs
- **THEN** the reported failure carries the output without a marker

#### Scenario: The retained text stays bounded

- **WHEN** a profile initialization fails with an output far larger than the budget
- **THEN** the retained text does not grow with the size of that output

### Requirement: A failing profile initialization keeps its output

When the lab cannot initialize an isolated profile and the run directory accepts a write, the untouched command output SHALL be kept there and the reported failure SHALL name the file that holds it. A failed write SHALL NOT replace the diagnosis.

#### Scenario: The output lands in the run directory

- **WHEN** a profile initialization fails and the run directory accepts a write
- **THEN** the untouched output is written under the run directory
- **AND** the reported failure names that file

#### Scenario: A rejected write keeps the diagnosis

- **WHEN** the run directory rejects the write
- **THEN** the reported failure still carries both ends of the output
- **AND** it names no file
