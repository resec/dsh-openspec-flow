# Proposal

## Why

`openspec_apply_next` also resyncs an apply that already started, and a worktree apply moves the session into its worktree. A later session can sit in the main root again: the host restores the directory, the user opens a new session, or a conversation returns to the project root. The planning copy for that change is no longer in main, so the entry's unconditional `assertDraftReviewReady` call fails while it loads the change through `openspec status`:

`Change 'add-dark-mode' not found. No changes exist.`

The `tool-surface` requirement "Apply resync tolerates a missing main planning copy" already says a started apply SHALL NOT read the change directory and SHALL use the recorded apply base instead. The entry did not follow it.

## What Changes

- In `lib/tools/apply.js`, resolve the recorded apply state before the draft gate. A state with status `active` or `landing` whose worktree still exists means apply already started, so the call skips `assertDraftReviewReady` and reuses the recorded base commit.
- Every other case keeps the gate: a change that never started still reads its artifacts and is refused when the planning copy or the readiness check fails, and a state without a worktree still needs the change directory.
- Keep the store lock on that path: a store-backed change resolves its registered store root through `openspec store list --json`, which reads the registry rather than the change directory, so the resync acquires the store lock and another project's holder still refuses it.
- Replace the existing resync test with one that truly moves the session back to the main root, and add tests for an unstarted change, a landing apply and a missing worktree.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. `tool-surface` already requires this behavior; only the implementation lagged, so this change sets `skip_specs: true`.

## Impact

- `lib/tools/apply.js`: the `openspec_apply_next` entry and one state helper.
- `test/review-apply.test.mjs`: the resync scenario, three guard tests and a store-lock resync test.
- No payload, schema, doc, dependency, hook, coverage-baseline or `dist/` change. A store-backed change resynced from the main root still takes its store lock, because the registry answers the store root without the change directory.
