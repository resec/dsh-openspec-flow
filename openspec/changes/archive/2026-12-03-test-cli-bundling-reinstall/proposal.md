# Proposal

## Why

`lib/openspec.js` fails closed when the plugin's runtime dependency is incomplete: an unresolvable package, a package without a `bin.openspec` entry, a `bin` path whose file is gone, a `version --json` call that prints no JSON, and a package manifest that names another package so the package root cannot be found each raise an error. Only the happy path and the version-mismatch branches have tests, so nothing stops a rewrite from dropping the recovery wording or the name of what is missing. The `cli-bundling` spec already requires the failure to tell the user to reinstall the plugin.

## What Changes

- Add five tests to `test/openspec.test.mjs`, one per failure path.
- Each test copies `lib/openspec.js` and `package.json` into a temporary installation tree, builds the broken state there (no `node_modules`, a manifest without `bin`, a manifest that names another package, a `bin` with no file, a bin that prints prose), and asserts the message.
- Assertions require `Reinstall the plugin` on the four reinstall paths, name the missing package, the missing `bin.openspec` entry, the unresolvable package root and the missing bin path, and require the version-call message to carry the exit code and the CLI output.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. `cli-bundling` already requires an incomplete installation to fail with a recovery action; only the tests were missing, so this change sets `skip_specs: true`.

## Impact

- `test/openspec.test.mjs`: five new tests and two fixture helpers.
- `docs/upgrading-openspec-cli.md`: the coupling inventory, the ordered edit sequence and the source list now cite `test/openspec.test.mjs:51` and `:75`, the lines the header block shifted.
- No `lib/`, spec, dependency, workflow, hook, coverage-baseline or `dist/` change.
