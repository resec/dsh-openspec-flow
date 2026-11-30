# Spec Delta

## MODIFIED Requirements

### Requirement: Packaging refuses a dirty working tree

The entrypoint SHALL refuse to pack when uncommitted changes exist outside `openspec/`, and SHALL treat a rename by both of its paths. Uncommitted changes under `openspec/` SHALL NOT block packing: the published set excludes that directory and the content check rejects it. It SHALL name the blocking paths, report ignored `openspec/` paths, and exit nonzero only when one exists. The metadata `dirty` flag SHALL be true exactly when the tarball carries an untracked path.

#### Scenario: A clean tree is accepted

- **WHEN** the working tree is clean and no artifact exists for the version
- **THEN** the entrypoint packs the tarball and writes the metadata

#### Scenario: Untracked or modified files block packing

- **WHEN** the working tree holds a modified or untracked file outside `openspec/`
- **THEN** the entrypoint packs nothing, names the blocking paths and exits nonzero

#### Scenario: Only OpenSpec paths are uncommitted

- **WHEN** the only uncommitted paths are under `openspec/` and no artifact exists for the version
- **THEN** the entrypoint packs the tarball with the metadata's `revision` at `HEAD` and its `dirty` flag false, reports those paths as ignored, and the tarball carries no `openspec/` path

#### Scenario: A published file is moved under OpenSpec

- **WHEN** a tracked published file is renamed into `openspec/` and nothing else is uncommitted
- **THEN** the entrypoint packs nothing, names the published side of the rename and exits nonzero

#### Scenario: An ignored file enters the tarball

- **WHEN** a `files` directory glob packs a path the repository does not track and no other path is uncommitted
- **THEN** the entrypoint packs the tarball and writes the metadata with `dirty` true

### Requirement: Packaging verifies the packed content

After packing into a temporary destination, the entrypoint SHALL verify the tarball against an unconditional core set plus the manifest's `files` expansion, and SHALL fail when a required path is missing or the tarball carries a test, OpenSpec or script path. The core set and the `files` globs SHALL come from the tracked paths, so an ignored or untracked file is never required. A failed check SHALL leave `dist/` unchanged for a rejected first pack and a rejected `--force` repack.

#### Scenario: A complete tarball passes

- **WHEN** the tarball carries `package.json`, the manifest's `main` and `exports` targets, `cordis.patch.yml`, `icon.svg`, every tracked `lib/` file, every tracked skill and the locale resources, and omits the tests and OpenSpec artifacts
- **THEN** the entrypoint moves it into `dist/` and writes the metadata

#### Scenario: The core set does not depend on the file list

- **WHEN** the manifest's `files` list drops `index.js` and the tarball omits it
- **THEN** the entrypoint fails and names `index.js`, because the core set requires it regardless of `files`

#### Scenario: A missing runtime file fails

- **WHEN** the tarball omits `index.js`, a tracked `lib/` file, a shipped skill or a locale file, whether or not the `files` list names it
- **THEN** the entrypoint fails, names the missing path, and leaves `dist/` without the rejected tarball or a new metadata file

#### Scenario: An ignored file is not required

- **WHEN** a file under `lib/` is ignored or untracked and the tarball omits it
- **THEN** the content check passes and names no missing path for it

#### Scenario: A forced repack fails the content check

- **WHEN** a `--force` repack produces a tarball that fails the content check
- **THEN** `dist/` still holds the previous artifact pair unchanged and the entrypoint exits nonzero
