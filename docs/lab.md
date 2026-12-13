# DSH lab

The lab runs the packaged plugin in an isolated DSH and verifies behavior that source-level tests cannot cover: installation, bundle composition, headless events, the review-channel endpoints, the Web GUI and card rendering. It never installs, restarts or modifies the development host profile.

## Prerequisites

- Node 24 satisfying `engines.node`; the lab entrypoints use the repository preflight.
- The pinned DSH, installed from npm at the plugin's `engines.dsh` version. The first online run caches it under `.cache/lab/dsh/`; later runs reuse it.
- Playwright and its Chromium binary at `PLAYWRIGHT_BROWSERS_PATH` when set, otherwise the Playwright-version bucket `<shared>/browsers/playwright-<version>/`. Bootstrap prepares it and records the path in `.cache/toolchain/manifest.json`:

```sh
./scripts/bootstrap.sh --deps-only
```

In an apply worktree, source the shared environment first; see [`apply-worktree-dev.md`](apply-worktree-dev.md).

- `pnpm` prepared by bootstrap into `<shared>/toolchain/pnpm/11.28.5/`; the record names the bucket and the lab uses it. DSH forwards plugin installation to pnpm. CI installs the same pin with `pnpm/action-setup`. A manual global install is only a fallback:

```sh
npm install --global pnpm@11.28.5
```

- A CJK font. The lab uses `.cache/lab/fontconfig/fonts.conf` when it exists and otherwise relies on the host font configuration. Without a CJK font the card labels render as boxes.

Bootstrap writes the worktree's toolchain record at `.cache/toolchain/manifest.json`. `./scripts/bootstrap.sh --deps-only` prepares the buckets and the record without hooks, the doctor or tests; collection then deletes unreferenced, unlocked buckets older than one hour, `--no-gc` skips it and `--gc-dry-run` only reports.

Run the preflight first:

```sh
npm run lab -- doctor
```

An absent DSH cache is reported as `will-install`, not as a failure. A missing recorded pnpm, a missing browser binary, a broken browser library, a missing CJK font, a wrong Node version or insufficient disk fails.

## Commands

```sh
npm run lab -- doctor
npm run lab -- cache list
npm run lab -- cache verify
npm run lab -- cache prune
npm run lab -- cache rm <version>/<shape>

npm run lab -- up --name poc --mode web [--keep] [--fresh-dsh] [--offline]
npm run lab -- run [--plugin <tarball>] -- "task"
npm run lab -- exec --name poc -- --profile verify-web --dump-config
npm run lab -- inspect --name poc --all
npm run lab -- down --name poc

npm run test:lab -- [scenario paths...] [--mock-only] [--include-real-model] [--cleanup] [--keep]
```

`up --mode web` prints the startup URL and keeps the isolated web instance running until `down` or SIGINT. `up --mode headless` prepares an instance for `exec` but does not keep a process. `run` is the one-shot headless path and uses a fresh sandbox.

`test:lab` with no paths discovers every `test/lab/**/*.scenario.mjs`. There is no `--all` flag for `test:lab`; `inspect` has one. The default is `--mock-only`; a real-model scenario is skipped unless `--include-real-model` is passed in an interactive local run. `--cleanup` removes the whole run directory after a pass; `--keep` keeps the isolated home, profile and project. A failure always keeps the full directory.

Switches take no value. `--offline`, `--fresh-dsh`, `--mock-only`, `--include-real-model`, `--cleanup` and `--keep` are boolean, and so is `inspect --all`, so the token after one of them is a positional argument: `--offline test/lab/x.scenario.mjs` is offline mode plus that one scenario. Only `--name`, `--mode`, `--plugin` and `cache prune --keep` take a value.

## Reusable scenarios

Put reusable scenarios under `test/lab/**/*.scenario.mjs`. The sample below is `test/lab/my-scenario.scenario.mjs`; a scenario in a deeper folder needs one `../` per extra level:

```js
import { defineScenario, expectCompleted } from '../../scripts/lab/index.mjs'

export default defineScenario({
  name: 'my-scenario',
  model: 'mock',
  async run(lab) {
    const run = await lab.headless.run({ prompt: '...' })
    expectCompleted(run)

    const web = await lab.web.open()
    await web.dismissOnboarding()
    await web.chooseWorkspace(lab.run.project)
    await web.send('hello')
    await web.expectText('Mock reply from the isolated lab.')
  },
})
```

The plain test entrypoint only collects top-level `test/*.test.mjs`, so `test/lab/**/*.scenario.mjs` does not slow down `npm test` or `test:affected`. Framework unit tests live at `test/lab-*.test.mjs` and do run in `npm test`.

The web driver enforces the open conditions instead of leaving them to the scenario. It waits until the body carries text and the client boot screen (`data-dsh-boot`) is gone, so the page it reports is the mounted application rather than the boot screen; a boot screen still shown at the deadline fails the run with the uncaught page error recorded before it when there is one, otherwise with that screen's text; a page that went away and an empty body are each named as such. The wait is followed by a page-error check: a page that raised an uncaught error fails the run with that error named. A clean page is screenshotted to `artifacts/web.png`, and `report.json` lists that path in `screenshots` together with every path a scenario passes to `web.screenshot`. `chooseWorkspace` names the scenario's absolute directory in the picker's `Edit path` field — the picker opens at the host home directory, so walking from `Home` only worked while the project sat under it — and throws when the picker does not open, offers no `Edit path` field or no `Open` button, does not enter the directory, or does not name it in the breadcrumb. When a workspace is already listed, the chip opens the workspace menu and the driver takes its `Add workspace…` entry to reach the picker. After `Open` it requires the picker to close and the workspace chip to show that directory's name, so a scenario never sends a message against an unselected page.

## POCs

One-off experiments belong under `.cache/lab/experiments/`. They are ignored by git, never discovered by `test:lab` and never part of pre-push. Import the lab API directly or call the CLI; the isolated home is the only state they touch.

```js
// .cache/lab/experiments/example.mjs
import { createLab, expectCompleted } from '../../../scripts/lab/index.mjs'
import { packPlugin } from '../../../scripts/lab/core/install.mjs'

const plugin = packPlugin({ outDir: '.cache/lab/tarballs/poc' })
const lab = await createLab({ pluginTarball: plugin, keep: true })
try {
  const run = await lab.headless.run({ prompt: 'Reply with one short sentence.' })
  expectCompleted(run)
  console.log(lab.run.dir)
} finally {
  await lab.close({ passed: true, keep: true })
}
```

## Remote lab and pre-push

The remote `lab` CI job is the lab gate for pull requests and `main`; it runs the same `npm run test:lab -- --mock-only` scenarios. The local pre-push hook no longer runs them: it runs strict OpenSpec validation, then the coverage stamp or `npm run verify`. `COVERAGE_SKIP=1` skips the whole `npm run verify` run, tests and coverage alike.

The offline maintainer path has no remote CI before its deferred push, so it runs `npm run test:lab -- --mock-only` locally before the local land. A missing prerequisite is a gate failure, not a reason to skip the gate.

## Artifacts

Each run writes under `.cache/lab/runs/<id>/artifacts/`:

- `report.json` — versions, cache source, plugin sha512 and dirty paths, checks, screenshot paths, page-event counts, verdict and evidence paths
- `manifest.json` — DSH and run metadata
- one `dump-config-<mode>.yml` per composed profile, `headless.ndjson`, `headless.stderr.log`, `web.log`, `mock.log`
- `init-<mode>.log` — the untouched output of a profile initialization that failed; the failure message names it
- copied session logs, card files and screenshots

The invocation's scenario summary, including skipped real-model scenarios, is written to `.cache/lab/reports/<id>.json`. The headless check records the run's `exitStatus` and `finalReason`, and every failed result that threw after the run directory was created, a provisioning failure included, carries the kept `runDir` so the scene is reachable from the summary.

Reports never contain tokens, cookies or API keys. Before the default post-pass cleanup removes the isolated home, sessions and cards are copied into `artifacts/`, so every evidence path survives.

## Cache

Entries live under `.cache/lab/dsh/<version>/<node-major>-<platform>-<arch>/`. An entry is installed in a temporary directory, verified with `--version`, marked `.complete` and renamed under a lock. `--fresh-dsh` installs a temporary DSH for that run; `--offline` uses only the cache and refuses to download. The two flags cannot be combined.

The pnpm store is chosen by pnpm and may be shared with the host; the report records the actual store path. npm uses `OPENSPEC_FLOW_NPM_CACHE` when set, otherwise `.cache/lab/cache/npm`; the `npm_config_cache` that npm exports to scripts no longer selects the cache, so only an explicit `OPENSPEC_FLOW_NPM_CACHE` can point the lab outside the workspace. The apply worktree environment exports the shared npm cache and a per-worktree `DSH_HOME`; see [`apply-worktree-dev.md`](apply-worktree-dev.md).
