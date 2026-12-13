# Tasks

## 1. The web driver waits for the application shell

- [ ] 1.1 In `scripts/lab/drivers/web.mjs`, make the shell wait require body text and the absence of the client boot screen; on the deadline name the first recorded page error, else the boot screen's text, else the empty body. Pass the recorded page errors from the web start path in `scripts/lab/index.mjs`. Verify with `node --test test/lab-web-helpers.test.mjs`.
- [ ] 1.2 Add the driver tests in `test/lab-web-helpers.test.mjs` for a mounted page, a boot screen that never clears, a recorded page error and an empty body; verify `node --test test/lab-web-helpers.test.mjs` passes.
- [ ] 1.3 State the open condition in `docs/lab.md`, reconciling the page-error promise with the new wait, and assert both in `test/lab-doc.test.mjs`; verify with `node --test test/lab-doc.test.mjs`.

## 2. The lab scenario passes end to end

- [ ] 2.1 Run `npm run test:lab -- --mock-only` on Node 24 and verify `install-smoke` passes, with `artifacts/web.png` showing the mounted application.
