# Tasks

## 1. Portable process start time

- [x] 1.1 Add the darwin-path cases to `test/pr-review-watch.test.mjs` before the reader changes: a stat reader that throws `ENOENT` plus a `ps` runner returning `Tue Dec  1 00:00:00 2026` yields `1796083200`, the runner receives `-p <pid> -o lstart=` with `LC_ALL=C` and `TZ=UTC`, and a non-zero status, an unparsable line and a thrown spawn each return `null`. Verify `node --test test/pr-review-watch.test.mjs` fails on the new cases before 1.2.
- [x] 1.2 Extend `processStartTime` in `scripts/pr-review-watch.mjs` with the injected `readStat` and `runPs` options, keep the `/proc/<pid>/stat` field 22 parse as the first source, fall back to `ps -p <pid> -o lstart=`, and return epoch seconds parsed as UTC or `null` when no source yields a numeric value; leave the lock acquisition, reclaim and release flow untouched. Verify the cases from 1.1 and the existing run-lock tests pass with `node --test test/pr-review-watch.test.mjs`.
- [x] 1.3 Rework the `the recorded start time is stable and is not the RSS field` case so it runs on every host: stability and numeric shape always, the `/proc` field 22 equality and the not-field-24 assertion on Linux, and a start-time-within-the-last-day sanity check on darwin. Verify `node --test test/pr-review-watch.test.mjs` passes on Linux, the darwin assertions have no branch that can be silently skipped, and the fallback scenario added to the spec is pinned by the existing `an owner file without identity fields age out after the reclaim age` case, which records a pid with no usable start time and reclaims after the age.

## 2. Toolchain staleness test

- [x] 2.1 Change `a changed pin or platform makes the record stale` in `test/toolchain.test.mjs` to read the record under a platform that is not the host's (`process.platform === 'darwin' ? 'linux' : 'darwin'`) and assert the stale reason names the platform. Verify `node --test test/toolchain.test.mjs` passes and the test no longer asserts `darwin` as a literal.

## 3. Documentation

- [x] 3.1 Update the run-lock paragraph of `docs/pr-review.md` to name the two start-time sources: `/proc/<pid>/stat` on Linux and `ps -p <pid> -o lstart=` in UTC on a host without it, and state that a host where neither yields a value falls back to the ten-minute age rule. Verify the paragraph reads back with both commands and `node --test test/pr-review-doc.test.mjs` passes.

## 4. Integration verification

- [x] 4.1 Run `openspec_inspect action="validate" change="fix-macos-host-test-failures" strict=true` and confirm zero issues.
- [x] 4.2 Run `npm run verify` on Node 24 and confirm the test summary and the coverage verdict pass, then run `node scripts/check-requirement-length.mjs --change fix-macos-host-test-failures` and confirm it reports no over-long requirement.
- [x] 4.3 Run `npm run test:affected -- scripts/pr-review-watch.mjs test/toolchain.test.mjs` and confirm it selects `pr-review-watch` and `toolchain` and passes.

## Workflow follow-up

- Re-run `npm test` on the macOS host after the fix and confirm the three previously red cases pass.
- Commit the implementation, run `npm run verify` on the clean committed tree so the coverage stamp is recorded, then run the apply review (`openspec_review` with `action="start"` and `review="apply"`) before the publish route.
- Publish the pull request, wait for green CI, merge with rebase, land and archive in the lifecycle, then publish the archive commit with `push-landed --push` and finish the local phase.
