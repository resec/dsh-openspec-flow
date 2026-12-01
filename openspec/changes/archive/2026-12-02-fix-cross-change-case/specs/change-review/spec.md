# Spec Delta

## ADDED Requirements

### Requirement: Change locations are matched without regard to case

When a finding's location carries an `openspec/changes/` segment, SHALL compare the `changes` segment and the change-name segment without regard to case on every platform: a differently cased spelling of the reviewed change SHALL be accepted as its own location, and a differently cased spelling of another change SHALL be refused and moved to `outOfScope`.

#### Scenario: A differently cased spelling of the reviewed change is accepted

- **WHEN** the reviewed change is `demo` and a finding's location is `openspec/changes/Demo/proposal.md:12`
- **THEN** the report is accepted

#### Scenario: A differently cased spelling of another change is refused

- **WHEN** the reviewed change is `demo` and a finding's location is `OPENSPEC/CHANGES/other/tasks.md:12`
- **THEN** the submission fails because the location names another change
