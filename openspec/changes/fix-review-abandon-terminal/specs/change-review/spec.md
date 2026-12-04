## MODIFIED Requirements

### Requirement: Draft readiness treats a blocked attempt as unreported

The draft review SHALL be ready only with a valid `pass` report, every in-threshold finding resolved or user-waived, no blocking length or execution result, and a matching hash. A below-threshold finding SHALL NOT block readiness. A `blocked` draft report SHALL count as an unreported attempt and name a draft `resume`; an abandoned record SHALL name `openspec_new_change`. Apply SHALL be refused while an enabled draft review is not ready; after apply starts, apply review rechecks both results.

#### Scenario: Ready review passes apply

- **WHEN** the draft review has a passing report, no unresolved in-threshold finding, no blocking length or execution result and a matching artifact hash
- **THEN** `openspec_apply_next` proceeds

#### Scenario: A below-threshold finding does not block readiness

- **WHEN** the draft review has a passing report and the only open finding is below the pass criteria
- **THEN** the draft review is ready

#### Scenario: Blocking length result blocks the first apply entry

- **WHEN** before apply starts, the draft record has a blocking length result and no unresolved in-threshold finding
- **THEN** `openspec_apply_next` fails and names `openspec_review` with `action: "resume"` and `review: "draft"`

#### Scenario: Blocking execution result blocks the first apply entry

- **WHEN** before apply starts, the draft record has a blocking execution result and no unresolved in-threshold finding
- **THEN** `openspec_apply_next` fails and names `openspec_review` with `action: "resume"` and `review: "draft"`

#### Scenario: Open blocker blocks apply

- **WHEN** the latest report has a finding at or above `passCriteria` that is not resolved
- **THEN** `openspec_apply_next` fails and names `openspec_review` as the next step

#### Scenario: Review is disabled

- **WHEN** the change policy disables draft review
- **THEN** `openspec_apply_next` does not require a draft review

#### Scenario: Legacy change has no policy

- **WHEN** a change predates the review policy and no policy file exists
- **THEN** `openspec_apply_next` does not enforce the gate before the first review start

#### Scenario: Apply started ignores the artifact drift

- **WHEN** apply started and the change artifacts no longer equal the draft record hash
- **THEN** the draft review readiness no longer reports the hash mismatch
- **AND** the next action points at the apply review

#### Scenario: A started apply defers the length check

- **WHEN** apply started and the current artifacts carry a blocking length result
- **THEN** `openspec_apply_next` does not refuse the resync for that result
- **AND** apply review start or resume rechecks it

#### Scenario: A started apply defers the execution check

- **WHEN** apply started and the current artifacts carry a blocking execution result
- **THEN** `openspec_apply_next` does not refuse the resync for that result
- **AND** apply review start or resume rechecks it

#### Scenario: Apply resync after a plan change proceeds

- **WHEN** `openspec_apply_next` runs again after apply started and the plan changed
- **THEN** the draft hash mismatch does not refuse the call

#### Scenario: A blocked report does not make the review ready

- **WHEN** the latest attempt carries a `blocked` report
- **THEN** the draft review is not ready and the next action names `openspec_review` with `action: "resume"` and `review: "draft"`

#### Scenario: A refreshed attempt waits for its report

- **WHEN** `resume` archived a blocked report and refreshed the same round
- **THEN** the review is not ready until the reviewer reports on the refreshed brief

#### Scenario: An abandoned record names a new change

- **WHEN** the draft record is abandoned, whatever report it carries and whatever its finding statuses
- **THEN** the next action names `openspec_new_change`, not a draft `resume` or `dispose`

## ADDED Requirements

### Requirement: An abandoned review stays abandoned

A record with state `abandoned` SHALL be closed. A finding `dispose` or `waive`, `self-report`, `retry`, `replace`, `waive-reviewer` and `extend`, and an `openspec_reviewer` `submit`, SHALL fail on it for either review kind and leave the record unchanged. No reviewer SHALL be messaged or started. The error SHALL name the review kind, state that the review was abandoned and name the recovery: start a new change or remove the review record. Read actions SHALL keep working.

#### Scenario: A finding disposition is refused

- **WHEN** the record is abandoned and `action: "dispose"` or a finding `action: "waive"` names the review kind
- **THEN** the call fails and states that the review of that kind was abandoned with the recovery
- **AND** the record state and every finding keep their status

#### Scenario: A reviewer submit is refused

- **WHEN** the record is abandoned and the slot reviewer calls `openspec_reviewer` with `action: "submit"`
- **THEN** the call fails and states that the review of that kind was abandoned with the recovery
- **AND** no report is written, the record is unchanged and the changer is not woken

#### Scenario: A self-report is refused

- **WHEN** the record is abandoned and `action: "self-report"` is called for the review kind
- **THEN** the call fails and states that the review of that kind was abandoned with the recovery
- **AND** no report is written and the record is unchanged

#### Scenario: Reviewer recovery actions are refused

- **WHEN** the record is abandoned and `retry`, `replace` or `waive-reviewer` is called for the review kind
- **THEN** the call fails and states that the review of that kind was abandoned with the recovery
- **AND** no reviewer is messaged or started and the record is unchanged

#### Scenario: An extension is refused

- **WHEN** the record is abandoned and `extend` is called with user approval, a reason and minutes
- **THEN** the call fails and states that the review of that kind was abandoned with the recovery
- **AND** no extension is recorded

#### Scenario: A blocked attempt does not change the abandoned next action

- **WHEN** the abandoned record's latest attempt carries a blocked report
- **THEN** `status` names `openspec_new_change` as the next action
- **AND** it does not name a draft `resume`, `dispose` or `wait`

#### Scenario: An open finding does not change the abandoned next action

- **WHEN** the abandoned record's latest report carries a finding that is still open
- **THEN** `status` names `openspec_new_change` as the next action
- **AND** it does not name `dispose`

#### Scenario: Reads still work

- **WHEN** the record is abandoned and `status`, `report` for a recorded round or the reviewer `read` is called
- **THEN** the call is not refused for the abandonment and reports the abandoned state
- **AND** `status` names `openspec_new_change` as the next action
