# Proposal

## Why

`browserPresent` in `scripts/lab/drivers/web.mjs` was documented as "true when a Chromium binary exists" but implemented as `existsSync(join(browsersPath))`, so any existing path — an empty bucket, a directory holding only `node_modules`, a half-written install — counted as an installed browser. The one test that covered it was titled `browserPresent is false for an empty directory` while asserting `true` for that same empty directory, so the test pinned the wrong behavior instead of catching it. Callers that skip the Chromium install step on a truthy result would then fail later at launch with no hint that the install was incomplete.

## What Changes

- `browserPresent` now reports true only when a Chromium executable is found under the root, by reusing the doctor's `findBrowserExecutable` lookup so the driver and `doctor` share one definition of "installed".
- The test is renamed to the executable contract and covers four inputs: an empty bucket, a directory holding only `node_modules`, an install-shaped directory without an executable, and the Playwright layout with the executable present, plus a removed root.
- The helper's doc comment states the same contract.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. `lab-harness` already requires the doctor to treat "the Playwright browser executable is absent" as a missing prerequisite and to fail with the install command, so the executable is the existing contract for "browser installed"; only the driver helper and its test disagreed with it. This change therefore sets `skip_specs: true`.

## Impact

- `scripts/lab/drivers/web.mjs`: the `browserPresent` body and doc comment, plus the import of the shared executable lookup.
- `test/lab-web-helpers.test.mjs`: the `browserPresent` test, renamed and extended to four inputs.
- No `docs/lab.md` change: it already describes the browser as the Chromium binary at `PLAYWRIGHT_BROWSERS_PATH` and never mentioned the helper.
- No payload, record, dependency, workflow, hook, coverage-baseline or `dist/` change.
