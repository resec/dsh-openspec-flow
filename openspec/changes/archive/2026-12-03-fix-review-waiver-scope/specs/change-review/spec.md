# Spec Delta

## MODIFIED Requirements

### Requirement: A waived reviewer is a coverage gap

A record with a user-waived reviewer SHALL skip the missing-report requirement for the round and object the waiver was approved on, but SHALL still require the artifact or tree hash, every finding at or above the pass criteria resolved or user-waived, and a passing verdict from the remaining review content. A below-threshold finding SHALL NOT block readiness. A later round, or the same round bound to another object, SHALL need its own passing report.

#### Scenario: Waived reviewer with no findings

- **WHEN** the reviewer is waived and no finding is open
- **THEN** readiness may pass with `coverageGap`

#### Scenario: Waived reviewer with an open blocker

- **WHEN** an unresolved finding at or above `passCriteria` exists
- **THEN** readiness still fails

#### Scenario: Waived reviewer with only a below-threshold finding

- **WHEN** the reviewer is waived and the only open finding is below `passCriteria`
- **THEN** readiness may pass with `coverageGap`

#### Scenario: A later round passes only on its own verdict

- **WHEN** the waiver was approved for an earlier round and the latest round's report is `changes-requested` with no open finding
- **THEN** readiness fails and names the latest verdict
- **AND** the next action is not `openspec_apply_next`

#### Scenario: A blocked later round is still an unreported attempt

- **WHEN** the waiver was approved for an earlier round and the latest round's report is `blocked`
- **THEN** readiness fails because the round has no report
- **AND** the next action is not `openspec_apply_next`

#### Scenario: A later round without a report is not ready

- **WHEN** the latest round is later than the waived round and has no report
- **THEN** readiness fails with the missing report
- **AND** `wait` returns `waiting` or `overdue` instead of `ready`

#### Scenario: A report on the waived round still needs a passing verdict

- **WHEN** the waived round gains a report whose verdict is not `pass`
- **THEN** readiness fails and names that verdict

#### Scenario: A round opened after a waiver wakes the reviewer

- **WHEN** `resume` opens a round after the waived one
- **THEN** the slot reviewer receives the wake message for the new round
- **AND** a later `waive-reviewer` approved for that round covers it

### Requirement: The changer reads the reviewer report without polling

`wait` SHALL NOT poll. It SHALL return `ready` when the latest round has a report or the reviewer's waiver covers the latest round, `overdue` at the deadline, and `waiting` otherwise; `waiting` sets `waitState: "waiting"` and ends the turn. The result SHALL come from a post-write read that re-reads inside the lock and changes only `changerSessionId`. The deadline remains `waitMinutes`.

#### Scenario: Reviewer already submitted

- **WHEN** the latest round has a report before `wait` is called
- **THEN** `wait` returns `ready` and the readiness calculation runs

#### Scenario: No report before the deadline

- **WHEN** the latest round has no report and the deadline has not passed
- **THEN** `wait` returns `waiting` and instructs the changer to end its turn

#### Scenario: Deadline has passed

- **WHEN** the wait deadline has passed and no report arrived
- **THEN** the wait returns `overdue`

#### Scenario: Wait does not sleep on a poll interval

- **WHEN** `wait` is called for a pending reviewer
- **THEN** it returns from the post-write read without a poll loop

#### Scenario: A waiver for an earlier round does not make wait ready

- **WHEN** the reviewer is waived for an earlier round and the latest round has no report
- **THEN** `wait` returns `waiting` or `overdue` instead of `ready`
