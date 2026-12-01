# Proposal

## Why

Land releases the apply session's change lock before it takes the lifecycle lock, because the lifecycle lock has to come first. When the lifecycle lock could not be taken (a dead owner's lock, for example), land threw without putting the change lock back: the state still said `active` with the old token, but the lock directory was gone, so another process could take the same change's lock while the state claimed this session owned it.

## What Changes

- When the handover fails before a fresh change lock is taken, land re-creates the released change lock under its original owner record, without waiting. A restore that cannot run is appended to the handover failure instead of replacing it, so the reported error still names why the merge stopped.
- A change lock that was missing before the handover stays missing; the state is not rewritten, because land never left `active` on this path.
- State the restored lock in the requirement and its failed-handover scenario, and keep a failure after the handover, which keeps the fresh lock, in its own requirement.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `apply-worktree`: `Land takes over the apply lock` says that the restored change lock keeps its token and that land does not wait for it; a new `Land keeps the fresh change lock when the merge fails` requirement states the branch that keeps the fresh lock.

## Impact

- `lib/worktree/land.js`: one restore step in the handover's `finally`.
- `lib/worktree/lock.js`: `acquireLock` accepts `owner`, the record to publish in the lock it creates. The ordering guard and the dead-owner and corrupt-lock handling are unchanged.
- `test/worktree-land.test.mjs`: three cases on the `readyLand` fixture, including one where another owner takes the released lock during the handover.
- `docs/apply-worktree.md`: one sentence in the land paragraph.
