# contributor-workflow Specification

## Purpose
Defines the contribution path for people who do not have DSH, a DSH profile or the plugin tools, and the quality gates that keep their pull requests reviewable.

## Requirements

### Requirement: CLI-only contribution path

The repository SHALL provide a contribution path that uses only its OpenSpec CLI and npm scripts. That path SHALL NOT require DSH, a DSH profile, a model provider or the plugin tools. A contributor MAY install DSH or the plugin locally, but a pull request SHALL NOT depend on that installation.

#### Scenario: The CLI-only path completes

- **WHEN** a contributor follows the documented commands
- **THEN** change creation, validation, implementation and tests run without plugin tools

#### Scenario: A local installation is optional

- **WHEN** a contributor installs the plugin locally
- **THEN** the pull request still carries every required artifact and evidence item

### Requirement: Every pull request carries an active change

Every pull request SHALL add or update exactly one active change under `openspec/changes/<name>/` and SHALL NOT archive that change. The change's `tasks.md` SHALL contain no unchecked task when the pull request is opened.

#### Scenario: Code arrives without a change

- **WHEN** a pull request changes code without touching an active change
- **THEN** CI rejects the pull request

#### Scenario: Two active changes arrive

- **WHEN** a pull request touches two active change directories
- **THEN** CI rejects the pull request
- **AND** the error names both changes

#### Scenario: A task is unchecked

- **WHEN** the touched change's `tasks.md` contains an unchecked task
- **THEN** CI rejects the pull request

#### Scenario: A change is archived in the pull request

- **WHEN** a pull request moves or deletes a change under `openspec/changes/archive/`
- **THEN** CI rejects the pull request

### Requirement: Bootstrap provisions the toolchain

The repository SHALL provide a bootstrap entrypoint. It SHALL resolve a Node 24 runtime satisfying `engines.node` from the host or download and verify the pinned fallback into the shared bucket. In default and full runs it SHALL install locked dependencies, Git hooks, the pnpm bucket and Chromium under `PLAYWRIGHT_BROWSERS_PATH` when set, else the worktree's Playwright-version bucket. Full mode SHALL run `npm run verify` and `npm run test:lab -- --mock-only`; the suite runs inside verification.

#### Scenario: The host has a qualifying runtime

- **WHEN** a qualifying Node 24 is available on the host
- **THEN** bootstrap uses it and downloads no other runtime

#### Scenario: The host has no qualifying runtime

- **WHEN** no qualifying runtime exists on the host
- **THEN** bootstrap downloads the pinned version into the shared version bucket and verifies it before use

#### Scenario: Full mode runs the complete gate

- **WHEN** bootstrap runs in full mode and the doctor passes
- **THEN** dependencies, hooks, the pnpm bucket, Chromium and the toolchain record are provisioned
- **AND** verification and the lab run, with the suite executed inside verification

#### Scenario: The pnpm bucket is prepared

- **WHEN** bootstrap prepares pnpm
- **THEN** it installs the pinned version into the shared version bucket and the record names it

#### Scenario: An explicit browser path is used

- **WHEN** `PLAYWRIGHT_BROWSERS_PATH` is set
- **THEN** bootstrap uses that path for the browser presence check and the Chromium installation

#### Scenario: No explicit path uses the default

- **WHEN** `PLAYWRIGHT_BROWSERS_PATH` is unset
- **THEN** bootstrap uses the worktree's Playwright-version bucket

### Requirement: Bootstrap leaves host state alone

Bootstrap SHALL leave the host shell configuration, global Git configuration and DSH profiles unchanged. It SHALL NOT install host system packages, run `openspec init` or `openspec update`, install the plugin or write tracked repository files. Host runtime discovery SHALL read common global install directories without invoking a version manager. Downloads and caches SHALL stay under the clone's ignored cache directory or an explicitly configured shared cache path.

#### Scenario: Host state is unchanged

- **WHEN** bootstrap runs
- **THEN** shell rc files, global Git configuration and DSH profiles are unchanged

#### Scenario: The CLI is never initialized or updated

- **WHEN** bootstrap invokes the OpenSpec CLI
- **THEN** it runs only change-scoped or read-only commands

#### Scenario: Version managers are not invoked

- **WHEN** bootstrap discovers a runtime from a global install directory
- **THEN** it reads that directory without calling the version manager itself

#### Scenario: An explicit shared browser path is used

- **WHEN** `PLAYWRIGHT_BROWSERS_PATH` names an absolute path outside the clone
- **THEN** bootstrap writes the browser cache there and leaves the clone's local browser directory untouched

### Requirement: Bootstrap honors the lab prerequisites

Bootstrap SHALL run the lab doctor before any test and SHALL run the tests or the lab only after the doctor passes. When a lab prerequisite is missing, such as a Linux CJK font, bootstrap SHALL fail with the doctor's correction-oriented message and SHALL NOT report full mode as passed.

#### Scenario: The doctor passes

- **WHEN** every lab prerequisite is present
- **THEN** the test suite and, in full mode, verification and the lab run

#### Scenario: A prerequisite is missing

- **WHEN** the doctor reports a missing CJK font or another prerequisite
- **THEN** bootstrap exits nonzero with the correction-oriented message
- **AND** it does not claim that full mode passed

### Requirement: Node pin follows the runtime baseline

The fallback Node version downloaded by bootstrap and the Node version used by CI SHALL equal the concrete version recorded in `coverage.baseline.json` and SHALL satisfy the runtime baseline in `project-invariants`. A test SHALL fail when the two versions diverge from that record.

#### Scenario: The baseline version changes

- **WHEN** `coverage.baseline.json` records a new Node version
- **THEN** bootstrap's fallback and CI use that version
- **AND** the pin test fails if either still uses the previous version

### Requirement: CI gates every pull request on Ubuntu

A pull request SHALL run Ubuntu CI. One job SHALL run the change and generated-skill checks, `npm run openspec:check` and `npm run verify`. A second job SHALL install Chromium with `PLAYWRIGHT_BROWSERS_PATH` under `.cache/lab/pw-browsers`, run `npm run lab -- doctor` and `npm run test:lab -- --mock-only`. Both jobs SHALL use the Node version from `coverage.baseline.json`. The repository SHALL NOT add a macOS CI job; macOS remains a local verification target.

#### Scenario: A pull request is opened

- **WHEN** a pull request is opened
- **THEN** one job runs verification and a second job runs the lab

#### Scenario: Both jobs use the baseline runtime

- **WHEN** CI starts either job
- **THEN** it installs the Node version from `coverage.baseline.json`

#### Scenario: Chromium lands where the doctor looks

- **WHEN** the lab job installs Chromium
- **THEN** it sets `PLAYWRIGHT_BROWSERS_PATH` to `.cache/lab/pw-browsers`

#### Scenario: Lab inputs are cached

- **WHEN** the pinned DSH and Chromium are cached
- **THEN** the lab job reuses them

#### Scenario: macOS remains local

- **WHEN** a contributor tests on macOS
- **THEN** the check is local and CI stays Ubuntu-only

### Requirement: Generated OpenSpec skills stay untracked

The repository SHALL ignore OpenSpec-generated skill directories matching `**/skills/openspec-*/` while keeping its own root `skills/openspec-*/`. CI SHALL reject a pull request that adds or changes a generated skill path, or a file carrying the generated frontmatter markers. Local installation SHALL remain allowed when it is not committed.

#### Scenario: Skills are installed locally

- **WHEN** a contributor installs OpenSpec skills locally
- **THEN** they are ignored and do not enter the pull request

#### Scenario: A generated copy enters the diff

- **WHEN** a pull request adds `.dsh/skills/openspec-propose/SKILL.md` or a renamed copy
- **THEN** CI rejects the pull request

#### Scenario: The repository's own skill changes

- **WHEN** a pull request changes the repository's root `skills/openspec-*`
- **THEN** the change is not treated as a generated copy

### Requirement: Restricted paths stay out of external pull requests

The repository SHALL restrict pull requests from changing `.githooks/`, `.github/workflows/`, `coverage.baseline.json`, `dist/`, `openspec/changes/archive/` and dependency versions in `package.json` and `package-lock.json`. CI SHALL fail on any of those paths. A restricted change SHALL be made in a separate maintainer-authored change, not in an external pull request.

#### Scenario: A restricted path changes

- **WHEN** a pull request changes one of these paths
- **THEN** CI fails and names the path

#### Scenario: A restricted change is needed

- **WHEN** the maintainer decides a restricted change is required
- **THEN** the change is made in a separate maintainer-authored change
- **AND** the external pull request stays clean

### Requirement: Maintainer controls review and archive

The maintainer SHALL review every external pull request, run the draft review before merge, and run an apply review on the PR head or rebased branch before merge when the watch is enabled. Archive SHALL require a ready apply review for the merged tree: reuse the PR review when its tree equals the merged tree, otherwise review the merged tree. The merge commit MAY carry the active change; the archive commit SHALL follow it. Contributor-local review records SHALL NOT be required or committed.

#### Scenario: Review before merge

- **WHEN** an external pull request is ready
- **THEN** the maintainer runs the draft review before merging it

#### Scenario: Apply review before merge

- **WHEN** an external pull request is ready and the PR review watch is enabled
- **THEN** the maintainer runs an apply review on the pull request head or its rebased landing branch before merging it

#### Scenario: Review before archive

- **WHEN** the merged change is to be archived
- **THEN** the maintainer archives it only after a ready apply review whose tree equals the merged tree

#### Scenario: The merged tree differs

- **WHEN** the merged tree differs from the reviewed tree
- **THEN** the PR checkout and its apply state are removed first
- **AND** the maintainer runs another apply review on the merged tree before archive

#### Scenario: Local review records stay local

- **WHEN** a contributor used the plugin locally
- **THEN** the review record stays local and the pull request remains self-contained

### Requirement: Contribution documents and templates are English

`CONTRIBUTING.md`, the issue templates and the pull request template SHALL be written in English. They SHALL state the CLI-only path, the required evidence, the restricted paths and the maintainer's review and archive responsibilities.

#### Scenario: An issue is opened

- **WHEN** a contributor opens an issue
- **THEN** the template asks for reproduction, acceptance commands, scope and evidence

#### Scenario: A pull request is opened

- **WHEN** a contributor opens a pull request
- **THEN** the template asks for the change name, linked issue, evidence and risk

### Requirement: Bootstrap and checks are tested

The bootstrap selection and planning logic, the change checks, the generated-skill checks and the Node pin SHALL be covered by plain Node tests that do not access the network. `npm run verify` SHALL remain the completion gate.

#### Scenario: The test suite covers the new checks

- **WHEN** the test suite runs
- **THEN** it exercises host runtime selection, download asset selection, change and task checks, generated-skill detection and node-pin consistency without network access

### Requirement: CI lab job provisions pnpm

The CI lab job SHALL install pnpm at the version the toolchain module pins, which is the value `project-invariants` defines, before `npm run lab -- doctor` and `npm run test:lab -- --mock-only`, because DSH forwards plugin installation to pnpm. The workflow test SHALL assert that the action is in the lab job before `npm ci`, that the version equals the pin, and that the lab documentation names the same version.

#### Scenario: A bare runner runs the lab

- **WHEN** the lab job starts on a runner without pnpm
- **THEN** it installs the pinned pnpm before the doctor and the lab
- **AND** the lab can add the plugin tarball

#### Scenario: The action is misplaced or unpinned

- **WHEN** the pnpm action is absent from the lab job, follows `npm ci`, or omits an explicit version
- **THEN** the workflow test fails and names the missing placement or pin

#### Scenario: The documented pin drifts

- **WHEN** the workflow's pnpm version, the version in `docs/lab.md` and the toolchain pin differ
- **THEN** the workflow test fails and reports all three versions

#### Scenario: The workflow pin drifts from the module

- **WHEN** the workflow pins a pnpm version other than the toolchain pin
- **THEN** the workflow test fails and names both versions

### Requirement: Bootstrap re-runs avoid duplicate work

Bootstrap SHALL accept `--skip-install` to reuse the dependencies already installed under `node_modules`, and SHALL fail with the `npm ci` instruction when that directory is absent. In full mode it SHALL run the instrumented verification and the lab without a separate plain test pass, because that verification executes the suite. The default mode SHALL keep installing dependencies and running the plain test suite.

#### Scenario: A re-run follows a failed lab step

- **WHEN** bootstrap runs with `--skip-install` and `--full` after a failed lab
- **THEN** the install step is skipped
- **AND** verification and the lab still run

#### Scenario: Dependencies are absent

- **WHEN** `--skip-install` runs without a `node_modules` directory
- **THEN** bootstrap exits nonzero before any test
- **AND** it names the `npm ci` command

#### Scenario: Full mode runs the suite once

- **WHEN** bootstrap runs in full mode
- **THEN** the instrumented verification executes the suite
- **AND** no separate plain test pass runs

#### Scenario: The default mode is unchanged

- **WHEN** bootstrap runs without options
- **THEN** it installs dependencies and runs the plain test suite

### Requirement: Bootstrap exposes download and browser recovery options

Bootstrap SHALL accept `--playwright-host URL` and pass it to the Chromium installer as the download host. It SHALL accept `--reset-browsers` to remove the resolved browser cache below the checkout's `.cache` or below the shared root before installing, so a stale lock does not block the run. A reset SHALL run the Chromium installation even when a browser is already present. It SHALL refuse `--reset-browsers` when the browser installation is skipped.

#### Scenario: The download host is redirected

- **WHEN** bootstrap runs with `--playwright-host https://mirror.example`
- **THEN** the Chromium installer receives that value as its download host

#### Scenario: A stale lock blocks the browser install

- **WHEN** bootstrap runs with `--reset-browsers` and the resolved path is a browser cache inside the repository
- **THEN** the resolved browser directory is removed before the install
- **AND** the install proceeds

#### Scenario: A browser is already installed

- **WHEN** bootstrap runs with `--reset-browsers`, the resolved path is a browser cache inside the repository, and a browser executable already exists
- **THEN** the resolved browser directory is removed
- **AND** the Chromium installation runs again

#### Scenario: Reset conflicts with a skipped install

- **WHEN** bootstrap runs with `--reset-browsers` and `--skip-playwright`
- **THEN** it exits nonzero
- **AND** the message names the conflicting options

#### Scenario: An explicit shared browser path is reset

- **WHEN** bootstrap runs with `--reset-browsers` and `PLAYWRIGHT_BROWSERS_PATH` names a bucket below the shared root
- **THEN** it removes that resolved directory before installing
- **AND** it leaves the default Playwright-version bucket alone

### Requirement: Bootstrap names the lab cache and its cleanup

Bootstrap SHALL report the lab DSH cache location and the `npm run lab -- cache prune` command when it finishes, so a user can reclaim stale cached DSH installs without reading the lab documentation. It SHALL print the command without running it.

#### Scenario: A run finishes

- **WHEN** bootstrap completes successfully
- **THEN** its output names the lab DSH cache location
- **AND** it names the `npm run lab -- cache prune` command

#### Scenario: The hint does not prune

- **WHEN** bootstrap reports the cleanup command
- **THEN** it prints the command and executes no cleanup command

### Requirement: Contribution documents state the coverage gate

`CONTRIBUTING.md` SHALL state the coverage gate: the absolute line, branch and function floors, the 1.00 point baseline guard, the new-code thresholds, `npm run verify` as the completion command, and the report-only command that prints the same verdict. The stated numbers SHALL match `coverage.config.json`.

#### Scenario: A contributor reads the thresholds

- **WHEN** a contributor prepares a pull request
- **THEN** the contribution document states every threshold the gate enforces
- **AND** it names the command that reports the same verdict

#### Scenario: A documented number drifts

- **WHEN** `coverage.config.json` and `CONTRIBUTING.md` disagree
- **THEN** the documentation test fails and names the metric

#### Scenario: A row is mislabelled

- **WHEN** the absolute-floor and new-code rows label a metric differently from the configuration
- **THEN** the documentation test fails and names the row and metric

### Requirement: The lab job installs a CJK font

The CI lab job SHALL install `fonts-wqy-zenhei` before `npm run lab -- doctor`, so the doctor's CJK font check passes without the larger `fonts-noto-cjk` download. The workflow test SHALL assert the package the workflow installs.

#### Scenario: The lab job installs its CJK font

- **WHEN** the lab job prepares the doctor's prerequisites
- **THEN** it installs `fonts-wqy-zenhei` before `npm run lab -- doctor`
- **AND** the workflow test asserts that package name

### Requirement: The CI actions declare the Node 24 runtime

The CI workflow SHALL use GitHub Actions releases that declare the Node 24 runtime: `actions/checkout@v7`, `actions/setup-node@v7`, `actions/cache@v6` and `pnpm/action-setup@v6`. The workflow test SHALL assert each of those major versions so a downgrade to a Node 20 release fails the suite.

#### Scenario: The workflow uses Node 24 actions

- **WHEN** the CI workflow runs
- **THEN** every action it uses declares the Node 24 runtime
- **AND** the workflow test asserts the four pinned major versions

#### Scenario: A Node 20 release is reintroduced

- **WHEN** an action reference is changed back to its Node 20 major version
- **THEN** `test/ci-workflow.test.mjs` fails

### Requirement: Pull-request CI runs the requirement length gate

Pull-request CI SHALL run the requirement-length gate after strict artifact validation, using the review classifier over each active change's delta and its main-spec baselines. The gate SHALL fail when a modified description exceeds 500 characters and is longer than its baseline. An unchanged or shortened legacy description SHALL NOT fail it. Strict validation reports an over-long added description first, before the gate runs.

#### Scenario: A modified description grows past the limit

- **WHEN** a modified description exceeds 500 characters and is longer than its main-spec baseline
- **THEN** the gate fails the job
- **AND** the failure names the current and baseline lengths

#### Scenario: A legacy description is unchanged or shortened

- **WHEN** a modified description exceeds 500 characters and is not longer than its baseline
- **THEN** the gate reports no blocking entry
- **AND** the job continues

#### Scenario: Strict validation reports an over-long added description

- **WHEN** a pull request adds a requirement description over 500 characters
- **THEN** strict artifact validation reports it and fails the job
- **AND** the gate does not run

#### Scenario: Strict validation fails for another reason

- **WHEN** strict artifact validation already fails
- **THEN** the gate does not run
- **AND** the job stays failed

### Requirement: A direct gate run covers added descriptions

A gate invoked directly, outside the CI step order, SHALL also fail on an added description over the 500-character limit, so a local run applies the full classifier. The CI step order SHALL remain unchanged.

#### Scenario: A direct run finds an over-long added description

- **WHEN** the gate runs directly on a change whose added description exceeds 500 characters
- **THEN** it exits nonzero
- **AND** it names the delta path, requirement and length

### Requirement: A failing length gate reports the handling

A failing length gate SHALL write one report to the job summary and the job log. The report SHALL state why the limit exists, list each blocking entry with its path, operation, requirement, length and baseline, name the official handling, name the delta file and requirement line (the file alone when no line is found), and name the local verification command. It SHALL annotate the delta spec file, fail the step, and fail closed when the CLI cannot run or its projection is unreadable.

#### Scenario: A blocking entry is reported

- **WHEN** the gate finds one blocking entry
- **THEN** the job summary shows the rationale, the entry, the official handling, the edit location and the command
- **AND** the job log shows the same report
- **AND** the delta spec file carries an annotation
- **AND** the step exits nonzero

#### Scenario: A local run prints the report

- **WHEN** the gate runs locally and no job summary is configured
- **THEN** the report goes to the log output
- **AND** the exit code is nonzero

#### Scenario: A requirement heading cannot be located

- **WHEN** the delta file has no heading matching the blocking requirement
- **THEN** the edit list names the file without a line number
- **AND** the step still exits nonzero

#### Scenario: The bundled CLI is unavailable

- **WHEN** the gate cannot execute the bundled CLI
- **THEN** it reports the failure and exits nonzero

#### Scenario: The projection cannot be parsed

- **WHEN** the CLI output is not a readable change or spec projection
- **THEN** it reports the failure and exits nonzero

### Requirement: The change check compares the base with the pull-request head

Pull-request CI SHALL run the change check against the pull request head commit, comparing the commits reachable from the head and not from the recorded base commit, instead of against the checked-out merge commit. Commits that land on the base branch after the pull request opens SHALL NOT count as pull-request changes. A pull request that itself changes a restricted path SHALL still fail.

#### Scenario: The base branch advanced after the pull request opened

- **WHEN** commits land on the base branch after the pull request opened
- **THEN** the change check reads only the pull request's own paths
- **AND** it does not report the landed paths as restricted

#### Scenario: The pull request changes a restricted path

- **WHEN** the pull request itself changes a restricted path
- **THEN** the check fails and names that path

#### Scenario: A reopened pull request

- **WHEN** a pull request is reopened without new commits
- **THEN** the check compares the same base and head commits
- **AND** the advanced base branch does not fail it

### Requirement: Label-authorized pull-request landing

When the `mergeable` label is present and the final apply review is ready, the landing command SHALL merge with `gh pr merge --rebase` and the session SHALL archive on main only when the merged tree equals the reviewed tree. Neither SHALL add or remove `mergeable`, squash, force, create a merge commit on main or modify a fork branch. A same-repository branch behind `main` MAY be updated by the sync command before the final review; `owner-review` MAY be maintained.

#### Scenario: The label authorizes landing

- **WHEN** a reviewed pull request carries the `mergeable` label
- **THEN** the landing command may merge it

#### Scenario: The label is absent

- **WHEN** `mergeable` is absent
- **THEN** the session leaves the pull request open, may maintain `owner-review`, comments the review and does not merge

#### Scenario: The advisory label does not authorize landing

- **WHEN** a pull request carries `owner-review` but not `mergeable`
- **THEN** the session does not merge it

#### Scenario: The merged tree matches

- **WHEN** the merged main tree equals the reviewed tree
- **THEN** the session archives the change after the merge

#### Scenario: The merged tree differs

- **WHEN** the merged main tree differs from the reviewed tree
- **THEN** archive is refused until another review is ready

#### Scenario: A same-repository pull request is synced

- **WHEN** a labeled same-repository pull request is behind `main` and the update is conflict-free
- **THEN** the session may update its branch through the sync command before the final review

#### Scenario: A fork branch is not updated

- **WHEN** a labeled fork pull request is behind `main`
- **THEN** the session does not update its branch and reports that the author must update it

### Requirement: The lab job pins the repository npm cache

The CI lab job SHALL set `OPENSPEC_FLOW_NPM_CACHE` to the npm cache directory restored by `actions/setup-node` before any lab command, so the lab resolves the same cache instead of downloading DSH dependencies into a fresh directory. The workflow test SHALL assert the value and that its assignment precedes `npm run lab -- doctor`.

#### Scenario: The lab job points the lab at the setup-node cache

- **WHEN** the lab job starts
- **THEN** it writes `OPENSPEC_FLOW_NPM_CACHE=$HOME/.npm` to `$GITHUB_ENV` before the doctor and the lab

#### Scenario: The workflow test asserts the pinned cache

- **WHEN** the workflow test reads the lab job
- **THEN** it checks the value and that the assignment precedes `npm run lab -- doctor`

### Requirement: Main pushes queue instead of cancelling the run in progress

The CI workflow SHALL cancel an in-progress run only for `pull_request` events: `cancel-in-progress` SHALL be `${{ github.event_name == 'pull_request' }}`, and the workflow-level concurrency group SHALL stay `ci-${{ github.ref }}`. A push to `main` SHALL wait as a pending run, while a new pull-request push SHALL still cancel the run for the previous head. The workflow test SHALL assert the workflow-level placement, the group and the conditional expression.

#### Scenario: A second push to main waits for the run in progress

- **WHEN** a second push to `main` arrives while the run for the first push is in progress
- **THEN** the second run starts after the first completes and neither run ends as cancelled

#### Scenario: A third push replaces the single pending run

- **WHEN** a third push to `main` arrives while one run is in progress and another is pending
- **THEN** the pending run is cancelled and the third push's run becomes the pending run

#### Scenario: A new pull-request push cancels the previous run

- **WHEN** a pull request receives a new push
- **THEN** the run for the previous head is cancelled and the new run starts

### Requirement: Contribution document states the task-group commit convention

`CONTRIBUTING.md` SHALL state that each numbered top-level `tasks.md` group that changes files gets its own commit carrying only that group's changes, that the subtasks of one group MAY share a commit, that a group that only runs checks leaves none, and that no CI check enforces the convention.

#### Scenario: A contributor implements the change

- **WHEN** a contributor implements a change on their branch
- **THEN** `CONTRIBUTING.md` tells them each numbered group that changes files gets its own commit carrying only its changes
- **AND** it allows the subtasks of one group to share a commit

#### Scenario: A commit combines two groups

- **WHEN** a contributor's commit carries changed files from two numbered groups
- **THEN** the document's rule does not count it for either group
- **AND** each group still needs its own commit

#### Scenario: A verification-only group is exempt

- **WHEN** a group only runs checks
- **THEN** the document states that it leaves no commit

#### Scenario: The document states that no check enforces it

- **WHEN** a contributor reads the convention
- **THEN** the document says no CI check enforces the rule

### Requirement: The OpenSpec check loads change metadata

`npm run openspec:check` SHALL reject a change whose metadata cannot be loaded. It SHALL run the bundled CLI's `status --change <name> --json` for every active change under `openspec/changes/`, excluding `archive`, and SHALL fail when that command cannot run, exits nonzero, reports an error status, or returns no readable projection. A change with no metadata file SHALL still load through the same check.

#### Scenario: Unparsable metadata fails the check

- **WHEN** an active change's `.openspec.yaml` does not parse, such as a multi-line `goal` cut by a YAML comment
- **THEN** the check exits nonzero
- **AND** the failure names the change and the parser message

#### Scenario: Unknown schema fails the check

- **WHEN** an active change's metadata parses but names a schema the CLI cannot resolve
- **THEN** the check exits nonzero
- **AND** the failure names the change

#### Scenario: Valid metadata passes

- **WHEN** every active change's metadata loads
- **THEN** the check exits zero

#### Scenario: No active change passes

- **WHEN** no active change exists under `openspec/changes/`
- **THEN** the check exits zero

#### Scenario: An unusable CLI fails closed

- **WHEN** the bundled CLI cannot be resolved or executed
- **THEN** the check exits nonzero
- **AND** the failure names the CLI problem

### Requirement: Bootstrap forwards arguments as whole words

The shell bootstrap entrypoint SHALL forward every argument it does not consume to `scripts/bootstrap.mjs` as exactly one argument. An argument SHALL keep its spaces, and an option SHALL keep the value bound to it, whether the argument precedes the `--` separator or follows it.

#### Scenario: An argument contains a space

- **WHEN** bootstrap is invoked with an argument such as `"a b"`, with or without the `--` separator
- **THEN** `scripts/bootstrap.mjs` receives `a b` as one argument

#### Scenario: An option value contains a space

- **WHEN** bootstrap is invoked with `--playwright-host "https://mirror.example/a b"`
- **THEN** the entrypoint receives the option and that whole value as two arguments

### Requirement: Contribution templates are covered by tests

The test suite SHALL read the pull request template and both issue templates. It SHALL fail when a template is missing, when the pull request template lacks one of its six body sections or the exactly-one-active-change instruction, or when a template names an `npm run` script that `package.json` does not define. It SHALL also fail when a template does not list `npm run check:requirement-length` among its self-check commands.

#### Scenario: A template reads a stale command

- **WHEN** a template lists an `npm run` command that `package.json` scripts do not define
- **THEN** the template test fails and names the command and the template

#### Scenario: A template drops the requirement-length gate

- **WHEN** one of the three templates no longer lists `npm run check:requirement-length`
- **THEN** the template test fails and names the template

#### Scenario: The pull request template drifts from the change gate

- **WHEN** the pull request template loses one of its six body sections (`Linked issue`, `Change`, `Root cause`, `Scope`, `Evidence`, `Risk and rollback`) or no longer requires exactly one active change
- **THEN** the template test fails and names the missing section or instruction

#### Scenario: A template is removed

- **WHEN** one of the three templates is absent
- **THEN** the template test fails and names the missing file

### Requirement: Bootstrap confines a browser reset to the repository caches

Bootstrap SHALL refuse `--reset-browsers` before deleting anything when the resolved browser directory is neither a cache below the checkout's `.cache` nor a cache below the resolved shared root, including the repository root and `PLAYWRIGHT_BROWSERS_PATH` pointing elsewhere, and SHALL name the path, the reason and the explicit cleanup step. It SHALL leave the refused directory and its browsers untouched and SHALL exit nonzero.

#### Scenario: A browser path outside the caches is refused

- **WHEN** bootstrap runs with `--reset-browsers` and `PLAYWRIGHT_BROWSERS_PATH` names a directory outside the repository's caches
- **THEN** it exits nonzero
- **AND** the message names that directory, says it is outside the repository and names the manual removal
- **AND** the directory and the browsers in it remain

#### Scenario: The repository root is refused

- **WHEN** bootstrap runs with `--reset-browsers` and the resolved browser directory is the repository root
- **THEN** it exits nonzero before deleting anything
- **AND** the message names the repository root as the refused target

#### Scenario: A tracked directory is refused

- **WHEN** bootstrap runs with `--reset-browsers` and `PLAYWRIGHT_BROWSERS_PATH` names a tracked directory inside the repository, such as `docs`
- **THEN** it exits nonzero before deleting anything
- **AND** the message says the directory is not a browser cache

#### Scenario: The default directory is still reset

- **WHEN** bootstrap runs with `--reset-browsers` and `PLAYWRIGHT_BROWSERS_PATH` is unset
- **THEN** the repository's own browser bucket is removed before the install
