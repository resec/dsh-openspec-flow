## Context

See [proposal.md](proposal.md) - Why. The web start path in `scripts/lab/index.mjs` calls `waitForShell`, then `confirmPageLoaded` (page-error check plus an `artifacts/web.png` screenshot), and scenarios then run `dismissOnboarding` and `chooseWorkspace`. The client mounts a boot screen carrying `data-dsh-boot` and removes it once the application mounts.

## Goals / Non-Goals

**Goals**

- The driver reports the Web GUI as open only once the client boot screen is gone.
- A boot screen that never clears fails the run with the uncaught page error recorded before the deadline when there is one, and otherwise with that screen's text; a page that went away and an empty body are each named as such.

**Non-Goals**

- No change to how the lab launches the web profile, obtains the token or calls the review channel.
- No retry or reload fallback; a boot screen that does not clear is a failure, not a reason to reload.
- No change to the plugin's browser bundle or to the host.

## Decisions

**Read the open condition from the boot screen, not from a sleep or an application control.** A fixed delay is timing-dependent and would hide a genuinely stuck boot. An application control such as the workspace chip is conditional on the profile's state, and the scenario itself selects the workspace, so the driver cannot require it. The boot screen is mounted by the client before the application and removed at mount, so its absence is the one signal that distinguishes "boot finished" from "boot screen showing".

**Keep the condition in `waitForShell`.** The web start path already calls it, and `confirmPageLoaded` stays about page errors and the screenshot, so the wait keeps its own seam. The screenshot taken after the wait therefore shows the mounted application, which is also the evidence a reader expects.

**Fail with the recorded page error, the boot screen's text, the page that went away, or the empty body on the deadline.** The predicate is "body carries text and no boot screen". A page error is what stops a boot from clearing, so the deadline diagnosis names the first recorded page error when there is one; otherwise it names the boot screen's text; a boot-screen read that fails is named as the page that went away, because an unread page is not an observed empty body; and the empty body is named only when the page shows no boot screen and the read succeeded. The wait runs before `confirmPageLoaded`'s error check, and the start path already records page errors while the page loads, so the wait takes that list rather than reordering the two calls: reordering would still miss an error raised during the wait itself. `confirmPageLoaded` keeps its check for an error that arrives after the shell. Only the deadline belongs to this diagnosis: a wait that rejects for another reason keeps its own error, because a closed page or a protocol failure explains itself better than a timeout message. This turns the current misleading `the workspace picker did not open` into the actual state of the page.

**Test at the driver seam with a page-shaped fake.** The fake page drives `waitForFunction` and `evaluate` so the tests cover the mounted page, the stuck boot screen, the recorded page error and the empty body, matching the existing helper tests.

## Risks / Trade-offs

- [The boot screen's `data-dsh-boot` marker is the web client's own DOM contract] → The spec and `docs/lab.md` state the condition, the driver test names the selector, and the `install-smoke` scenario is the integration guard: if the marker disappears, the driver returns to the weak body-text check and the scenario fails again on the workspace chip.
- [A boot failure now costs the full wait] → Accepted: one bounded wait of the existing 30 seconds, and the failure names the recorded page error or the boot screen text instead of a later, unrelated step.

## Migration Plan

Not applicable: the driver's behaviour changes, its call signature gains one optional input, and no stored state is affected.
