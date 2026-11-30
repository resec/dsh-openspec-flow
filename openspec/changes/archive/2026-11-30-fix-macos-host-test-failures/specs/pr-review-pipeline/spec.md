# Spec Delta

## MODIFIED Requirements

### Requirement: Run lock recovery

The run lock SHALL record the owner PID and its process start time on macOS and Linux. A command SHALL reclaim the lock when the owner PID is gone or its recorded start time no longer matches, SHALL reclaim a corrupt owner file only when the lock is older than ten minutes, and SHALL refuse and report the owner when a live process with the matching start time holds it. A host without a start time SHALL fall back to the ten-minute age rule. A reclaim SHALL be reported as `stale-lock-reclaimed`.

#### Scenario: A killed run no longer blocks the next one

- **WHEN** the recorded owner PID no longer exists
- **THEN** the next command reclaims the lock and proceeds with its work

#### Scenario: A reused PID is not a live owner

- **WHEN** the recorded PID belongs to a process whose start time differs from the recorded start time
- **THEN** the command reclaims the lock and proceeds

#### Scenario: A live owner still refuses the run

- **WHEN** the recorded PID is alive with the matching start time
- **THEN** the command exits, reports the owner, and changes nothing

#### Scenario: A lock without identity ages out

- **WHEN** the owner file predates the identity fields and the lock is older than ten minutes
- **THEN** the command reclaims the lock and proceeds

#### Scenario: A host without a start time falls back

- **WHEN** the owner record carries no readable process start time and the lock is older than ten minutes
- **THEN** the command reclaims the lock and proceeds with its work

#### Scenario: Two commands reclaim one stale lock

- **WHEN** two commands find the same stale lock at the same time
- **THEN** exactly one reclaims it and the other refuses with the owner that claimed it

#### Scenario: A reclaim is reported

- **WHEN** a stale lock is reclaimed
- **THEN** the command prints `stale-lock-reclaimed` with the previous owner PID and timestamp and still produces its normal result
