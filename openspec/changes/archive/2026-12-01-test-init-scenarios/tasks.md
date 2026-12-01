# Tasks

## 1. Assert the empty-project scenario

- [x] 1.1 Assert `openspec/changes/` and `openspec/changes/archive/` exist after the first `openspec_init` call.
- [x] 1.2 Assert no `AGENTS.md` is generated at the project root.

## 2. Assert the existing-config scenario

- [x] 2.1 Write a custom `openspec/config.yaml` before the second call and assert its bytes are unchanged afterwards.
- [x] 2.2 Record `fake.stats.spawns` before the second call and assert it is unchanged afterwards, so an init that runs the CLI while keeping the config would fail.

## 3. Assert the read-only scenario

- [x] 3.1 Make a temporary project directory read-only with `chmodSync` (skip when `process.getuid?.() === 0`), call `openspec_init`, and assert the actionable `openspec_init cannot write to` rejection, no CLI run and no `openspec/` directory or `AGENTS.md` afterwards.

## 4. Prove the assertions bite

- [x] 4.1 Confirm the `changes/archive` assertion fails when the directory is absent.
- [x] 4.2 Confirm the existing-config and read-only assertions fail when the config and writability guards are removed.

## 5. Verify

- [x] 5.1 Run `node --test test/integration.test.mjs`.
- [x] 5.2 Run `npm run verify -- --base refs/remotes/origin/main` on Node 24 after the implementation commit, and record the test summary and the coverage verdict.
- [x] 5.3 Run `openspec validate test-init-scenarios --strict` and `npm run openspec:check`.
