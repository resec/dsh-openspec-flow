# development-workflow Delta

## MODIFIED Requirements

### Requirement: DSH runtime version alignment

The repository SHALL pin `engines.dsh` to the exact DSH runtime the plugin is verified against and SHALL set `engines.node` to the range recorded in `project-invariants`, which is the range that DSH version declares in its own manifest.

#### Scenario: Manifest declares a DSH runtime

- **WHEN** a contributor edits `package.json` to declare the target DSH runtime
- **THEN** `engines.dsh` names one exact version with the `=` prefix
- **AND** `engines.node` mirrors the registry's declared range

#### Scenario: DSH dependency upgrade

- **WHEN** the targeted DSH version changes
- **THEN** the contributor reads the new DSH version's `engines.node` before editing `package.json`
- **AND** the registry's range is updated in the same change
- **AND** `engines.node` follows the registry
- **AND** `engines.dsh` is updated to the new exact version
- **AND** the manifest passes the DSH compatibility check for that runtime

#### Scenario: Runtime mismatch is rejected

- **WHEN** the running DSH version differs from `engines.dsh`
- **THEN** DSH's install or startup check rejects the plugin unless the profile holds an exact-version exemption

### Requirement: DSH runtime upgrades follow a documented procedure

The repository SHALL document one procedure for moving `engines.dsh` to a new exact DSH runtime and SHALL follow it for every upgrade. The procedure MUST state the compatibility gate, the target version's declared Node range, the target release's declared pnpm version, the DSH coupling inventory, the ordered edits, the candidate verification, the test matrix, release and rollback.

#### Scenario: An upgrade starts with the target runtime facts

- **WHEN** a maintainer selects a target DSH version
- **THEN** the maintainer records its release notes and compare link
- **AND** confirms the exact version is published on the npm registry
- **AND** records its declared `engines.node` and the Node major its tests require
- **AND** records the pnpm version the target tag declares in its root `packageManager`

#### Scenario: Manifest and runtime baseline move together

- **WHEN** the target DSH version declares a different Node range or primary major
- **THEN** `engines.dsh` names the target exact version with the `=` prefix
- **AND** `engines.node` equals the declared range
- **AND** when the declared range moves the primary major, `coverage.config.json` and the `project-invariants` baseline change in the same change

#### Scenario: The candidate runtime is verified before release

- **WHEN** the manifest names the target runtime
- **THEN** an isolated install of that runtime composes the plugin bundle without a skipped-bundle diagnostic
- **AND** a live boot of that runtime registers the plugin's tools, skills and policy
- **AND** the plugin test suite and coverage gate pass

#### Scenario: A rejected upgrade is rolled back

- **WHEN** the candidate runtime fails a check or a live smoke
- **THEN** the manifest, documentation and installed runtime return to the previous exact version
- **AND** the same checks pass on the restored version

#### Scenario: A version exemption does not replace verification

- **WHEN** a maintainer considers a profile version exemption for the plugin
- **THEN** the exemption is treated as a local diagnostic only
- **AND** the repository does not ship or record it as evidence of compatibility

#### Scenario: The guide carries no upgrade record

- **WHEN** a maintainer finishes an upgrade and updates the guide
- **THEN** the guide's content remains the procedure and the current pin
- **AND** no section records that upgrade's version-to-version changes, measurements or outcomes
- **AND** the upgrade's evidence lives in the change artifacts and commit history

#### Scenario: The pnpm pin moves with the target

- **WHEN** the target tag declares a different pnpm version
- **THEN** the toolchain pin, the CI workflow and the lab documentation change in the same change
- **AND** the lab passes with that version

### Requirement: Online local completion via pull request

After apply review, a maintainer-authored change SHALL publish a pull request, wait for green CI, merge it with `gh pr merge --rebase`, retarget the reviewed worktree to the merge commit after verifying the merge tree equals the reviewed tree, and run `openspec_apply_worktree action=land`. Land SHALL archive, commit, write the manifest and remove the worktree and branch. The maintainer SHALL push the archive commit with `push-landed`.

#### Scenario: A maintainer change is published

- **WHEN** the apply review is passed and the publish gates pass
- **THEN** the reviewed branch is pushed and a draft pull request is opened and marked ready

#### Scenario: The local pull request is merged

- **WHEN** CI is green, the head contains `origin/main` and the reviewed tree matches
- **THEN** the owner merges the pull request with `gh pr merge --rebase`

#### Scenario: The reviewed worktree is retargeted

- **WHEN** the merge commit tree equals the reviewed tree
- **THEN** the owner resets the worktree branch to the merge commit and runs `openspec_apply_worktree action=land`

#### Scenario: The archive commit is pushed

- **WHEN** land has archived the change and written the manifest
- **THEN** `push-landed --push` publishes the archive commit

## ADDED Requirements

### Requirement: Change-check refusals land directly on main

A maintainer-authored change SHALL NOT be pushed directly to `main` when a pull request could merge it. A change whose `package.json` dependency, engine or package-manager edit the pull-request change check refuses SHALL skip the pull request: after its apply review it SHALL push the implementation commits and the archive commit together, and that push SHALL pass the pre-push validation and verification gates.

#### Scenario: A dependency or engine change skips the pull request

- **WHEN** the change edits a `package.json` dependency, engine or package-manager field
- **THEN** the maintainer does not publish a pull request
- **AND** the local lab run passes before the change lands
- **AND** the land is recorded as a deferred offline land and the implementation and archive commits are published with the landed-push command
- **AND** the push runs the pre-push validation and verification gates
