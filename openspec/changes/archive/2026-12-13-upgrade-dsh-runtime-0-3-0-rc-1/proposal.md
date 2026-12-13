# Upgrade the DSH runtime pin to 0.3.0-rc.1

## Why

The plugin pins `engines.dsh` to `=0.2.2-rc.2`. Upstream published `0.3.0-rc.1` as the npm `next` tag on 2026-12-12, and its upgrade guides change two surfaces this plugin uses: `v0.2.3-alpha.2/tool-registry-roots` removes `ctx.tools.definitions()` and the second `register(tool, { when })` argument, and `v0.2.3-alpha.1/node-24-22-3` moves the DSH Node floor to `^24.22.3 || >=26.13.1`. Staying on rc.2 leaves the compatibility claim behind the maintained release line, and the next DSH silently drops the management-tool gate and breaks the independent reviewer.

## What Changes

- Move `engines.dsh` from `=0.2.2-rc.2` to `=0.3.0-rc.1` and `engines.node` from `>=24.9.0` to `^24.22.3 || >=26.13.1`.
- Bump the plugin version from 0.10.0 to 0.10.1 so every packaged skill's `metadata.generatedBy` names the release that carries this runtime.
- **BREAKING (Host contract)**: read the global tool snapshot with `ctx.tools.getAll()` instead of the removed `ctx.tools.definitions()` in the reviewer entry.
- **BREAKING (Host contract)**: replace the removed `register(tool, { when })` gate on the three management tools with agent-scoped registration driven by `/opsx-admin`. The guide's `AgentToolRegistry` alternative is unavailable here because the plugin may not import `@deepseek-ai/*`.
- Teach `scripts/node-version.mjs` the `^` comparator so the runtime preflight can evaluate the declared range, and update the comparator and documentation tests that assume a single `>=` range.
- Declare the review channel route's authentication policy explicitly as `anonymous`, so 0.3.0's new default (`required`) does not add a second gate in front of the handler that already admits through `connection.admit`.
- Record the landing rule for this shape of change: the pull-request change check refuses a `package.json` engine edit on every pull request, so `development-workflow` gains the dependency-or-engine landing exception that the existing direct-land practice already used.
- Update the documented baseline and coupling inventory (`README.md`, `CONTRIBUTING.md`, `AGENTS.md`, `docs/upgrading-dsh-runtime.md`, `docs/upgrading-openspec-cli.md`) and regenerate `coverage.baseline.json` on Node 24.22.3.
- Record the 0.3.0 contract diff in `design.md`, including the surfaces verified unchanged: subprocess, workingDirectory, systemPrompt, skills, commands, agents, llm, subagents, the two Client slots and the Client module loader protocol.

Not included: any `client.js` change — both slots, the module loader protocol, the turn-tail owner props and the React API surface it uses are unchanged; no new dependency; no OpenSpec CLI pin move; the primary Node major stays 24, so `coverage.config.json` is unchanged.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `project-invariants`: the `Runtime baseline` requirement states the new `engines.node` range, and `pnpm pin follows the DSH target` names 0.3.0-rc.1 as the target release.
- `coverage-gate`: the runtime preflight must evaluate the declared range syntax, including a caret alternative, instead of a single `>=` bound.
- `development-workflow`: `engines.node` mirrors the target release's declared range, the upgrade procedure states that range instead of a floor, and a new requirement lets a change the pull-request check refuses for a dependency or engine edit land directly on `main`.

## Impact

- `package.json`, `package-lock.json`, `skills/*/SKILL.md` (five `metadata.generatedBy` values).
- `scripts/node-version.mjs`; `test/node-version.test.mjs`, `test/contributor-docs.test.mjs`.
- `reviewer.js`; `lib/admin.js`, `lib/init.js`, `lib/tools/query.js`; `lib/review/settings.js`; `test/fake-context.mjs` with the admin, reviewer, settings and integration tests.
- `README.md`, `CONTRIBUTING.md`, `AGENTS.md`, `docs/upgrading-dsh-runtime.md`, `docs/upgrading-openspec-cli.md`.
- `coverage.baseline.json`: its `node.version` first names the runtime to provision, then the regenerated file records the new range.
- Downstream: the eval repository derives the DSH version from `engines.dsh`; the profile installs a tarball, so the release step repacks and reinstalls it.
