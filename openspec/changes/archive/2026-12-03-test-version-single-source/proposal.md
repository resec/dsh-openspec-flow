# Proposal

## Why

The CLI pin and the Node baseline each already have one source: `package.json` `dependencies` for `@fission-ai/openspec`, `coverage.config.json` `primaryNodeMajor` plus `package.json` `engines.node` for the runtime. The restatements do not follow that source. The five skill frontmatter files and both contributor documents repeat the values, and the tests that guard them compare against hardcoded literals, so changing the source alone leaves stale copies that still pass.

## What Changes

- Derive the expected skill `metadata.upstream` from `PINNED_CLI_VERSION`, the constant that reads the `@fission-ai/openspec` dependency, instead of the literal `openspec@2.2.0`.
- Extend the contributor documentation test to scan `README.md` and `AGENTS.md` for every CLI version literal and `README.md`, `AGENTS.md` and `CONTRIBUTING.md` for every Node major literal, and to compare each one with its source, keeping the versions in the documents rather than removing them.
- Compare the `engines.node` ranges stated in `README.md` and `CONTRIBUTING.md` with `package.json`, and the range's major with `coverage.config.json` `primaryNodeMajor`.
- Update the CLI upgrade guide, which told maintainers to edit the derived skill assertion.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. The `project-invariants` `Consumers reference these values` requirement binds only the CONTRIBUTING.md coverage-floor snapshot; it says nothing about README/AGENTS restatements of the CLI pin or the Node baseline, so this change adds a test-only obligation and sets `skip_specs: true`. A requirement would have to bind every future restatement in every document, which the change deliberately leaves out of scope.

## Impact

- `test/skills.test.mjs`, `test/contributor-docs.test.mjs`
- `docs/upgrading-openspec-cli.md`
- No CLI version, Node baseline, dependency, schema or runtime behaviour change.
