# Tasks

## 1. Align the helper with the executable contract

- [x] 1.1 Make `browserPresent` report true only when the doctor's `findBrowserExecutable` finds a Chromium executable under the given root, and state that contract in its doc comment.

## 2. Guard the contract

- [x] 2.1 Replace the `browserPresent is false for an empty directory` test with one named for the executable contract, asserting false for an empty bucket, false for a bucket holding only `node_modules`, false for an install-shaped directory without an executable, true for the Playwright layout with the executable, and false for a removed root.
- [x] 2.2 Confirm the new assertions fail against the previous `existsSync` body: `git stash push -- scripts/lab/drivers/web.mjs`, `node --test test/lab-web-helpers.test.mjs` fails with `true !== false`, then `git stash pop`.

## 3. Verify

- [x] 3.1 Run `node --test test/lab-web-helpers.test.mjs` and `node --test test/lab-doctor.test.mjs`.
- [x] 3.2 Run `openspec validate fix-browser-present-assertion --strict`, `npm run openspec:check` and `npm run verify` on Node 24 after the implementation commit, and record the test summary and the coverage verdict.
