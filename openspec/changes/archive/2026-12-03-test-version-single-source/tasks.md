# Tasks

## 1. Bind the skill frontmatter assertion

- [x] 1.1 Derive the expected `metadata.upstream` from `PINNED_CLI_VERSION` instead of the `openspec@2.2.0` literal.

## 2. Bind the documentation literals

- [x] 2.1 Scan `README.md` and `AGENTS.md` for every CLI version literal, including the visible `tag vX.Y.Z` labels, and compare each with `package.json`.
- [x] 2.2 Scan `README.md`, `AGENTS.md` and `CONTRIBUTING.md` for every Node major literal and compare each with `coverage.config.json`; compare the `engines.node` range in `README.md` and `CONTRIBUTING.md` with `package.json`.
- [x] 2.3 Update the CLI upgrade guide so it no longer tells maintainers to edit the derived assertion.

## 3. Verify

- [x] 3.1 Run `node --test test/skills.test.mjs test/contributor-docs.test.mjs`.
- [x] 3.2 Temporarily bump the `@fission-ai/openspec` dependency, `engines.node` and `coverage.config.json` `primaryNodeMajor` by one; confirm the CLI and Node assertions fail; restore all three files. The permanent negative tests in `test/contributor-docs.test.mjs` cover the document drift without touching the manifest.
- [x] 3.3 Run `node --test test/skills.test.mjs test/contributor-docs.test.mjs`, `npm run openspec:check` and `npm run verify`.
