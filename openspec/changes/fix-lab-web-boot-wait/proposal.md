## Why

The lab's Web GUI open check accepts any non-empty body text, and the client boot screen ("Loading plugins…") is non-empty text, so `install-smoke` screenshots the boot screen and dismisses onboarding before the application mounts. The `Preview Notice` then opens on top of the workspace button, the forced click lands on the notice, and the scenario fails with `the workspace picker did not open` although the plugin and the runtime are fine. This blocks the lab gate on DSH 0.3.0-rc.1 with a misleading diagnosis.

## What Changes

- The web driver's shell wait requires the application shell: the body carries text and the client boot screen is gone. A boot screen still present at the deadline fails the run with the uncaught page error recorded before the deadline when there is one, and otherwise with that screen's text; a page that went away and an empty body are each named as such.
- The open check keeps its page-error check and its screenshot, which now show the mounted application rather than the boot screen.
- The onboarding dismissal therefore runs against a mounted page, so the preview notice is dismissed before a scenario selects a workspace.
- The `lab-harness` capability states the shell condition in its Web GUI scenarios, and `docs/lab.md` states it for contributors.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `lab-harness`: the Web GUI open and onboarding scenarios state that the driver waits for the application shell, not merely for body text.

## Impact

- `scripts/lab/drivers/web.mjs`: the shell wait implementation and its deadline diagnosis.
- `scripts/lab/index.mjs`: the web start path passes the recorded page errors into the wait.
- `test/lab-web-helpers.test.mjs`: regression tests for the shell wait.
- `test/lab-doc.test.mjs`: the assertion for the stated open condition.
- `docs/lab.md`: the stated open conditions.
- `openspec/specs/lab-harness/spec.md`: updated by archive from this change's delta.
- No plugin runtime code, public tool surface, dependency, engine or packaging change.
