# Spec Delta

## MODIFIED Requirements

### Requirement: Same-head idempotency and new-head rounds

The watch SHALL NOT start another review for a head whose `pr` review is published in the current format. A prepared or failed head SHALL be re-emitted for retry without a new round, and resume only when a recorded round reviewed its tree. A commented head with an older marker format SHALL be re-emitted for publication only, without a new round. A changed head SHALL start a new round after its findings are disposed, and a passed `pr` review SHALL start no further round until the head changes.

#### Scenario: Commented head

- **WHEN** the poll sees a PR whose head equals the last processed head and its watch entry records the current comment format as `commented`
- **THEN** it skips the PR and starts no reviewer

#### Scenario: Old-format commented head

- **WHEN** the poll sees a commented head whose watch entry carries no current comment format
- **THEN** it re-emits the candidate for publication with `resume: true` and starts no new review round

#### Scenario: Unpublished head

- **WHEN** the poll sees a recorded head whose status is `prepared` or `failed` and a recorded round reviewed that head's tree
- **THEN** it re-emits the candidate with `resume: true` and its worktree, without starting a new round

#### Scenario: Prepared head without a round

- **WHEN** the poll sees a recorded head whose status is `prepared` or `failed` and no recorded round reviewed that head's tree
- **THEN** it re-emits the candidate with `resume: false` and its worktree so the session starts the first round

#### Scenario: Passed review

- **WHEN** the latest trusted review result is passed and its publish succeeded
- **THEN** the watch stops reviewing that head and waits for a new head or the PR to close
