## ADDED Requirements

### Requirement: A closed finding cannot be disposed again

`openspec_review` with `action: "dispose"` SHALL refuse a closed finding: one verified in a later round, or waived with user approval and waiver text. The refusal SHALL name the finding's current status and say it is closed. The rule SHALL hold for the single `id` form, for a finding `waive` and for each entry of a `dispositions` batch, and a refused call SHALL leave the review record unchanged. A record that readiness calls unclosed stays disposable.

#### Scenario: A closed finding is refused

- **WHEN** the caller disposes or waives a finding that is verified in a later round or waived with user approval
- **THEN** the call fails with the finding's current status and the closed state in the message
- **AND** the review record is unchanged

#### Scenario: A batch naming a closed finding writes nothing

- **WHEN** a `dispositions` batch names a closed finding in one entry
- **THEN** the call fails for that entry and no entry of the batch is written

#### Scenario: A record readiness calls unclosed stays repairable

- **WHEN** a finding is waived without a user approval, or verified without a later round
- **THEN** the disposition is accepted so the record can be repaired
