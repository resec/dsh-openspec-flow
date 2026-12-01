# Tasks

## 1. Stop handling

- [x] 1.1 In `scripts/run-signal.mjs`, give `stopRunChild` an injectable kill operation (default `process.kill`) and treat `EPERM` from the group `SIGKILL` and from the group poll as "the group still exists": keep polling until `ESRCH` or the existing bound, and keep raising every other error. Verify `node --test test/run-signal.test.mjs` passes on Node 24.
- [x] 1.2 In `test/run-signal.test.mjs`, add regression cases with an injected kill that records its calls: (a) the poll answers `EPERM` then `ESRCH`, assert the recorded sequence is `SIGKILL`, `EPERM` probe, `ESRCH` probe and that resolution follows the `ESRCH` probe; (b) the group `SIGKILL` answers `EPERM` and the poll then `ESRCH`, assert the same sequence; (c) the poll answers `EPERM` on every call (the fake raises after 500 probes so a missing deadline check fails fast), assert `stopRunChild` resolves only after the 250 ms bound (elapsed at least 200 ms) and records far fewer probes than a spin would; (d) the group `SIGKILL` and the poll each answer `EACCES`, assert `stopRunChild` rejects with that error. Verify the file passes on Node 24.

## 2. Verification

- [x] 2.1 Run `npm run test:affected -- scripts/run-signal.mjs test/run-signal.test.mjs` and confirm it selects the run-signal test file.
- [x] 2.2 Run `npm run verify` on Node 24 and confirm the test summary and the coverage verdict pass.
- [x] 2.3 Run `npm run check:requirement-length` and `openspec_inspect` with `action: "validate"` and `strict: true`, and confirm both report no finding.

## Workflow follow-up

- Commit the implementation, run the apply review on the committed tree, publish the pull request, merge after green CI, land the change and push the archive commit.
- After the fix, run `node --test test/run-signal.test.mjs` and the full suite under the eight-file concurrency on the macOS host that reported the flake, and record the result; the injected cases cover the branch on Linux, but only the macOS run confirms the real `EPERM` window no longer fails the test.
