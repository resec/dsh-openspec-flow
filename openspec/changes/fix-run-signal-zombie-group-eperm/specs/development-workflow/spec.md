# Spec Delta

## ADDED Requirements

### Requirement: A group with only unreaped members is still being stopped

The stop's group `SIGKILL` and its follow-up poll SHALL treat `EPERM` as "the group still exists" on a platform where an exited-but-unreaped group answers `EPERM`, and SHALL keep waiting for `ESRCH` up to the 250-millisecond stop bound. Neither answer SHALL be reported as a stop failure; `signalRunChild` is outside this rule, any other error SHALL still be raised, and the run's exit status SHALL stay unchanged.

#### Scenario: An unreaped group is waited out

- **WHEN** the group poll answers `EPERM` because the group's members have exited and are not yet reaped
- **THEN** the entrypoint keeps polling instead of failing
- **AND** once the reap makes the poll answer `ESRCH`, the stop completes and the run keeps its exit status

#### Scenario: The SIGKILL reports the same answer

- **WHEN** the group `SIGKILL` answers `EPERM` because every member has exited and none is reaped
- **THEN** the entrypoint proceeds to the wait instead of raising the error
- **AND** the follow-up poll's `ESRCH` completes the stop

#### Scenario: The bound still ends a persistent answer

- **WHEN** the group poll answers `EPERM` for the whole wait
- **THEN** the stop returns at the 250-millisecond bound instead of spinning past it

#### Scenario: Another error still fails

- **WHEN** the group signal or poll raises an error other than `EPERM` or `ESRCH`
- **THEN** the entrypoint raises that error
