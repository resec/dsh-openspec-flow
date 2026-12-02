# Tasks

## 1. Align the helper with the executable contract

- [x] 1.1 Make `browserPresent` report true only when the doctor's `findBrowserExecutable` finds a Chromium executable under the given root, and state that contract in its doc comment.

## 2. Guard the contract

- [x] 2.1 Replace the `browserPresent is false for an empty directory` test with one named for the executable contract, asserting false for an empty bucket, false for a bucket holding only `node_modules`, false for an install-shaped directory without an executable, true for the Playwright layout with the executable, and false for a removed root.
- [x] 2.2 Confirm the new assertions fail against the previous `existsSync` body: `git stash push -- scripts/lab/drivers/web.mjs`, `node --test test/lab-web-helpers.test.mjs` fails with `true !== false`, then `git stash pop`.

## 3. Verify

- [x] 3.1 Run `node --test test/lab-web-helpers.test.mjs` (3 pass) and `node --test test/lab-doctor.test.mjs` (10 pass) plus `npm run lint` on Node 24.
- [x] 3.2 Run `openspec validate fix-browser-present-assertion --strict` (valid), `npm run openspec:check` (195 passed), `node scripts/check-requirement-length.mjs` (ok), `node scripts/check-generated-skills.mjs --base <base>` (ok) and `node scripts/check-pr-change.mjs --base <base>` (ok). `npm run verify` exits 1 on this host because `spawnSync ps` fails with `EPERM`, which breaks two `test/pr-review-watch.test.mjs` cases that also fail on the unmodified base; the instrumented suite reports 1950 pass, 2 fail and 98.80 % line, 93.93 % branch, 99.42 % function coverage.
