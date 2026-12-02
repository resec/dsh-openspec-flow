# Proposal

## Why

The pre-push hook exits before `npm run verify` when `COVERAGE_SKIP=1` is set, so the flag skips the whole instrumented run: the unit tests and the coverage verdict together. Three documents and the pre-push hook's header comment said it "skips only coverage", which reads as if the tests still ran.

## What Changes

- State in `docs/lab.md` that `COVERAGE_SKIP=1` skips the whole `npm run verify` run.
- State the same in `AGENTS.md`, `README.md`, the message `scripts/install-hooks.mjs` prints and the header comment of `.githooks/pre-push`.
- Pin the corrected sentence in `test/lab-doc.test.mjs` so the old wording fails the doc test.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. The coverage specs already say `COVERAGE_SKIP=1` skips verification without evaluating the stamp, and the hook already behaves that way; only the prose disagreed, so this change sets `skip_specs: true`.

## Impact

- `docs/lab.md`, `AGENTS.md`, `README.md`: one sentence each.
- `scripts/install-hooks.mjs`, `.githooks/pre-push`: the install message text and a header comment.
- `test/lab-doc.test.mjs`: the pinned wording.
- No behavior, spec, workflow, dependency, coverage-baseline or `dist/` change; the hook edit touches a comment only.
