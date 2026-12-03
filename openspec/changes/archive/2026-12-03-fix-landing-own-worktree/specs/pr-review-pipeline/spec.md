# Spec Delta

## ADDED Requirements

### Requirement: Landing checkout separation

The landing command SHALL keep its checkout in its own worktree at `.cache/pr-review/worktrees/pr-<n>-land`. `abandon` and the landing `state --forget` SHALL remove only that checkout and leave the watch checkout `pr-<n>` and its entry in place. `finish` SHALL remove the landing checkout after the merge and hand the watch checkout and entry to the watch's own forget. A landing recorded on another checkout, including a legacy `pr-<n>`, SHALL be detached in place and left for removal by hand.

#### Scenario: Prepare creates a separate checkout

- **WHEN** `prepare <n> --apply` creates a landing for a reviewed pull request that no earlier landing records
- **THEN** the landing branch is checked out at `pr-<n>-land` and no file under `pr-<n>` is written

#### Scenario: Abandon keeps the review checkout

- **WHEN** a prepared landing is abandoned while the pull request is open
- **THEN** the landing checkout is removed, the watch entry still names `pr-<n>`, and that directory still exists

#### Scenario: Forget keeps the review checkout

- **WHEN** a terminal landing is forgotten with the landing `state --forget`
- **THEN** the landing checkout is removed, the watch entry still names `pr-<n>`, and that directory still exists

#### Scenario: A landing recorded on the watch checkout is rebuilt

- **WHEN** `prepare` finds a landing entry whose recorded checkout is not `pr-<n>-land`
- **THEN** it detaches the recorded checkout in place, records the landing at `pr-<n>-land`, and leaves the old directory for the operator to remove by hand

#### Scenario: The previous checkout is not clean

- **WHEN** `prepare` rebuilds a landing and the previously recorded checkout has local changes
- **THEN** it refuses with that checkout path and leaves both the checkout and the landing entry unchanged
