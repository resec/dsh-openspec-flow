## MODIFIED Requirements

### Requirement: Review next actions name the round entry

A next action naming `openspec_review` with `start`, `resume`, `dispose` or a finding `waive` SHALL carry the entry name. It SHALL name `start` when the entry has no record; `resume` when a record exists, no finding is open, and either the object differs or a finding is fixed; and `dispose` with the entry name while any finding is open. An abandoned record SHALL name `openspec_new_change`. Once apply started, a `beforeApply` next action SHALL name the `beforeArchive` entry status, not `resume`.

#### Scenario: A not-started draft review names start

- **WHEN** `status` reads a change whose `beforeApply` entry has no record
- **THEN** `nextAction` is `openspec_review action=start review=draft`

#### Scenario: Fixed findings name resume

- **WHEN** the latest report is recorded, no finding is open, and findings are fixed but not verified
- **THEN** `nextAction` is `openspec_review action=resume review=draft`

#### Scenario: A stale apply object names resume

- **WHEN** an apply review has a record, no finding is open, and the current tree differs from the recorded tree
- **THEN** `nextAction` is `openspec_review action=resume review=apply`

#### Scenario: A stale pr object names resume

- **WHEN** a `pr` review has a record, no finding is open, and the current tree differs from the recorded tree
- **THEN** `nextAction` is `openspec_review action=resume review=pr`

#### Scenario: An open finding names dispose

- **WHEN** a draft record exists, the object changed and a finding is still open
- **THEN** `nextAction` is `openspec_review action=dispose review=draft`
- **AND** it does not name `resume`

#### Scenario: An open apply finding names dispose

- **WHEN** an apply record exists, the tree changed and a finding is still open
- **THEN** `nextAction` is `openspec_review action=dispose review=apply`
- **AND** it does not name `resume`

#### Scenario: An open pr finding names dispose

- **WHEN** a `pr` record exists, the tree changed and a finding is still open
- **THEN** `nextAction` is `openspec_review action=dispose review=pr`
- **AND** it does not name `resume`

#### Scenario: Draft status after apply started names the apply review

- **WHEN** `status` for a `beforeApply` review runs after apply started and the artifacts changed
- **THEN** the next action names the `beforeArchive` entry
- **AND** it does not name a frozen draft resume

#### Scenario: An abandoned record names a new change

- **WHEN** `status` reads a change whose review record is abandoned while a finding is open
- **THEN** `nextAction` is `openspec_new_change`, not `openspec_review action=dispose`

## ADDED Requirements

### Requirement: An abandoned record's next action overrides the attempt state

Every next action for an abandoned record SHALL name `openspec_new_change`, overriding the entry action another requirement names for a blocked attempt, an unreported attempt or an open finding, for either review kind.

#### Scenario: A blocked attempt yields a new change

- **WHEN** the record is abandoned and its latest attempt carries a blocked report
- **THEN** `nextAction` is `openspec_new_change`
- **AND** it does not name `resume`, `dispose` or `wait`

#### Scenario: An unreported attempt yields a new change

- **WHEN** the record is abandoned and its latest attempt carries no report
- **THEN** `nextAction` is `openspec_new_change`
- **AND** it does not name `wait` or `self-report`

#### Scenario: An open finding yields a new change

- **WHEN** the record is abandoned and its latest report carries a finding that is still open
- **THEN** `nextAction` is `openspec_new_change`
- **AND** it does not name `dispose`
