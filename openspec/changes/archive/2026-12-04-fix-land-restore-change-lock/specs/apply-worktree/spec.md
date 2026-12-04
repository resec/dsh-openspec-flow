# Spec Delta

## MODIFIED Requirements

### Requirement: Land takes over the apply lock

Land SHALL verify the state `lockPid` is its own process and `lockToken` matches the live change lock, release that lock as owner, set `status: landing`, acquire the lifecycle lock, then a fresh change lock, and record the fresh lock's token/pid in the state. A pid/token mismatch SHALL refuse; a dead owner SHALL use `recover`. When the handover fails before a fresh change lock is taken, land SHALL restore `status: active` and put the released change lock back under its token, without waiting.

#### Scenario: The owner releases and land takes over

- **WHEN** land starts in the apply owner process and the token matches
- **THEN** it releases its own change lock, sets `landing`, acquires lifecycle and then a fresh change lock

#### Scenario: A mismatched owner is refused

- **WHEN** the pid or token does not match the live lock
- **THEN** land refuses without deleting the lock

#### Scenario: A dead owner uses recover

- **WHEN** the live change lock is held by a dead process
- **THEN** land reports `openspec_apply_worktree action=recover` and refuses, and the user recovers the lock before retrying land

#### Scenario: A failed handover restores active

- **WHEN** the lifecycle or fresh change lock cannot be acquired
- **THEN** land fails before the merge, the state stays `active` with its token, and the released change lock is back under that token
- **AND** an owner that took the change lock meanwhile is reported instead
- **AND** the handover failure stays the reported error, with the restore outcome appended

## ADDED Requirements

### Requirement: Land keeps the fresh change lock when the merge fails

After the handover takes the lifecycle and the fresh change lock, a failure as main moves or as the fast-forward is refused SHALL leave `status: active` with the fresh lock's token and pid and SHALL keep that lock. Land SHALL NOT put a released lock back for this branch.

#### Scenario: A failure after the handover keeps the fresh lock

- **WHEN** main moved or the fast-forward failed after the fresh change lock was taken
- **THEN** the state stays `active` with the fresh lock's token and pid
- **AND** land keeps that fresh change lock instead of restoring a released one
