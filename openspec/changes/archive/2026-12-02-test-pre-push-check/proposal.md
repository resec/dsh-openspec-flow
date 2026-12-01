# Proposal

## Why

`test/pre-push-spec.test.mjs` points `CHANGE_DIR` at `openspec/changes/draft-review-length-gate`, a change that was archived long ago. The path never exists, so `splitSpec()` always reads the main spec and the test only runs `assert.match` against prose. It cannot notice a broken gate: `scripts/check-pre-push.mjs` could stop validating main specs or archived tasks, or stop requiring active changes to be `in-progress`, and the test would stay green. It reacts only when someone edits the spec text, which is not the behavior the hook needs.

## What Changes

- Move the case into `test/check-pre-push.test.mjs`, which already builds the same fixture, and delete `test/pre-push-spec.test.mjs`: the replacement runs `scripts/check-pre-push.mjs` as the hook runs it, against a temporary project, so a broken scope decision fails the test.
- Cover the one case `test/check-pre-push.test.mjs` does not: an in-progress change whose delta the full `openspec validate --all --strict` rejects must not block the main-only gate. The test asserts the full check fails on that delta first, then asserts the gate passes and prints `pre-push gate: ok`.
- Drop the archived `draft-review-length-gate` constant and `splitSpec()`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. `development-workflow` already requires a main-only push to validate main specs and archived tasks and to require every active change to report `in-progress`, and its `A main-only push ignores an in-progress change` scenario already says the hook does not validate that change. The script and `test/check-pre-push.test.mjs` already implement and cover that contract; only this stale prose test was adrift, so the change sets `skip_specs: true`.

## Impact

- `test/check-pre-push.test.mjs`: one more case, the real gate spawned in a temporary project.
- `test/pre-push-spec.test.mjs`: deleted; its only behavioral case moved into the file above.
- No implementation, hook, dependency, coverage-baseline or `dist/` change.
- The deleted file's prose assertions survive as a main-spec presence test in `test/check-pre-push.test.mjs`: it reads `openspec/specs/development-workflow/spec.md` directly and asserts the two requirement headings, the `coverage-gate` reference, the `any other stamp outcome SHALL run verification` clause and the lab-gate scenario. A compression of that requirement therefore fails a test, which OpenSpec strict validation alone would not notice because it only checks the structure of the requirements that remain. The behavioral guards are unchanged: the gate runs `openspec validate --specs --strict` and `--archived --strict` (asserted with the exact argv in the same file), and the coverage stamp and its skip order are covered by `test/coverage-stamp.test.mjs` and `test/hooks.test.mjs`. No case is repeated from the behavioural suite.
