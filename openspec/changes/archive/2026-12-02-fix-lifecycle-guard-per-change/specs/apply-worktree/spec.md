# Spec Delta

## MODIFIED Requirements

### Requirement: Locks are acquired in one fixed order

A caller that needs both locks SHALL acquire the lifecycle lock before the change lock and release the change lock before the lifecycle lock. A caller SHALL NOT acquire the lifecycle lock while holding that change's change lock; another change's change lock SHALL NOT block the request. A request that names no change SHALL be refused while this process holds any change lock in the same git common directory.

#### Scenario: Lifecycle comes first

- **WHEN** a caller acquires both locks
- **THEN** the lifecycle lock is held before the change lock is requested

#### Scenario: Reverse order is refused

- **WHEN** a caller holds the change lock for the change it names and requests the lifecycle lock
- **THEN** the plugin refuses the request instead of deadlocking

#### Scenario: Another change's lock does not block

- **WHEN** a caller holds another change's change lock and requests the lifecycle lock for its own change
- **THEN** the lifecycle lock is granted

#### Scenario: An unnamed request is refused while a change lock is held

- **WHEN** a caller holds any change lock in the common directory and requests the lifecycle lock without naming a change
- **THEN** the plugin refuses the request because the unnamed request cannot show which change it concerns
