# Proposal

## Why

`--reset-browsers` deletes the resolved browser directory recursively. The resolution step returns `PLAYWRIGHT_BROWSERS_PATH` unchanged when it is absolute, so pointing it at a cache shared with the host or with other projects, such as `~/.cache/ms-playwright`, made bootstrap delete every browser in that directory. The deletion happened inside `prepareChromium` with no check of what it was removing, while the bootstrap requirement only leaves host state alone for shell configuration, global Git configuration and DSH profiles.

## What Changes

- Add a reset guard that only accepts a browser cache below the checkout's `.cache` or below the resolved shared root, and refuses the repository root, a tracked directory such as `docs`, another worktree's `.cache` and any path outside those caches. The whole main worktree is not accepted: a plugin-created apply worktree lives at `<main>/.cache/openspec-flow/worktrees/<key>`, so that would accept its root, tracked files and `node_modules`.
- Keep the reset lock-serialized for the shared bucket too: the guard runs before the lock and only decides what may be removed, so `<main>/.cache/openspec-flow/shared/browsers/playwright-<version>` stays resettable under the same lock instead of forcing a manual removal.
- Refuse before acquiring the install lock and before deleting anything, so a refused shared path is not touched and no lock file appears in it.
- Have `prepareChromium` run the guard whenever a reset is requested, and have bootstrap check the resolved path before any install step so `--reset-browsers` with a shared path exits nonzero with the refusal instead of after `npm ci`.
- Name the refused path, the reason and the explicit cleanup step in the message.
- State the confinement in `docs/apply-worktree-dev.md` and `CONTRIBUTING.md`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `contributor-workflow`: a new requirement confines a browser reset to the repository's browser caches and refuses anything else with a message that names the path and the manual cleanup; the recovery requirement now removes only a browser cache below `.cache`, and its explicit-path scenario is limited to such a cache.

## Impact

- `scripts/worktree-env.mjs`: the reset guard and its call in `prepareChromium`.
- `scripts/bootstrap.mjs`: the early guard in `main` and the root passed by `runBrowserStep`.
- `test/worktree-env.test.mjs`, `test/bootstrap.test.mjs`: a refused shared path and a refused repository root keep their browsers, and the CLI exits nonzero.
- `docs/apply-worktree-dev.md`, `CONTRIBUTING.md`: the reset confinement and its refusal.
- No help-text, dependency, workflow, hook, coverage-baseline or `dist/` change; the default `.cache/lab/pw-browsers` reset is unchanged.
