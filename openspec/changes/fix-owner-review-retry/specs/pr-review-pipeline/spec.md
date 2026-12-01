# Spec Delta

## MODIFIED Requirements

### Requirement: Apply-state cleanup

The watch SHALL determine whether a tracked PR is closed or merged by querying its state, and SHALL remove the checkout and matching apply state before any merged-tree review. It SHALL provide an operator command that performs the same cleanup for a tracked change. It SHALL remove the entry only when the entry names that checkout and SHALL refuse otherwise. It SHALL keep only the watch entry of a tracked PR whose `ownerReview` head still holds the label, until reconcile clears that field.

#### Scenario: Removing a closed PR checkout

- **WHEN** the watch determines that a tracked PR is closed or merged and its apply state names that checkout
- **THEN** it deletes that apply state entry and reports the cleanup

#### Scenario: A closed PR whose label removal failed

- **WHEN** cleanup finds a closed tracked PR whose `ownerReview` head is still recorded
- **THEN** it keeps the watch entry so the next reconcile retries the label removal, and still removes the checkout and the matching apply state

#### Scenario: Merged before the final review

- **WHEN** a PR is merged and its merged tree needs a final pr review
- **THEN** the watch removes the checkout and matching apply state before that review starts

#### Scenario: Stopped schedule

- **WHEN** the schedule is stopped with a PR checkout and apply state still present
- **THEN** the operator command removes the matching checkout and state without starting a review

#### Scenario: Foreign apply state

- **WHEN** the apply state names a different worktree
- **THEN** the watch refuses to delete it and leaves the state untouched
