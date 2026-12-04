# Spec Delta

## MODIFIED Requirements

### Requirement: Landing candidate discovery

`candidates` SHALL be read-only and list open pull requests that carry `mergeable`, whose watch entry records the current head as `commented`, that satisfy every landing gate other than the latest-main preparation gate, with no other unfinished landing and no own landing in a stopped phase. It SHALL report behind-`main` and same-repository flags, mark a behind same-repository entry syncable, refuse a behind fork entry for author update, and report the first refusal and a dirty worktree once.

#### Scenario: Eligible labeled pull request

- **WHEN** an open pull request carries `mergeable`, its watch entry records the current head as `commented`, every candidate gate passes, no other landing is unfinished and its own landing is not in a stopped phase
- **THEN** `candidates` lists it with its number, head, change, base, behind-main state and same-repository flag

#### Scenario: Behind same-repository candidate

- **WHEN** an eligible pull request is same-repository and GitHub reports its branch behind `main`
- **THEN** `candidates` lists it with `syncable: true` so the run can update the branch

#### Scenario: Behind fork candidate

- **WHEN** an eligible pull request is cross-repository and GitHub reports its branch behind `main`
- **THEN** `candidates` refuses it with an author-update reason and lists no syncable entry

#### Scenario: The latest-main gate does not exclude the entry

- **WHEN** a same-repository pull request satisfies the candidate gates but its head does not contain `main`
- **THEN** `candidates` lists it with `syncable: true` instead of refusing it for the latest-main preparation gate

#### Scenario: Refused pull request

- **WHEN** the listing returns an open pull request without the label, or a pull request has an uncommented or moved watch entry, or fails another gate
- **THEN** `candidates` does not list it and reports the first refusal reason

#### Scenario: An unlabeled pull request is never inspected

- **WHEN** an open pull request does not carry the `mergeable` label
- **THEN** the label-scoped listing does not return it, so `candidates` neither lists nor reads it

#### Scenario: Another landing is unfinished

- **WHEN** another pull request holds an unfinished landing
- **THEN** `candidates` does not list this pull request and reports the unfinished landing

#### Scenario: Own landing recorded review-failed

- **WHEN** a pull request's own landing is in the `review-failed` phase
- **THEN** `candidates` does not list it and reports the recorded failure

#### Scenario: Dirty main worktree

- **WHEN** a path outside every `openspec/changes/` directory is uncommitted in the main worktree
- **THEN** `candidates` reports the blocked worktree once and lists no pull request

#### Scenario: Listing writes nothing

- **WHEN** `candidates` runs
- **THEN** it writes no watch or landing state and leaves the pull request unchanged

## ADDED Requirements

### Requirement: Stopped landing refusal

`candidates` SHALL refuse a pull request whose own landing records a phase outside the open landing phases, reporting the phase, the recorded error and the action that clears it, and SHALL NOT evaluate that pull request's landing gates or list it.

#### Scenario: Own landing blocked by a rebase conflict

- **WHEN** a pull request's own landing is in the `blocked` phase
- **THEN** `candidates` does not list it and reports the recorded rebase conflict with the recovery of updating the branch so it contains `main` and running `prepare` again, or removing the label to give up

#### Scenario: Own landing stopped before the merge

- **WHEN** a pull request's own landing is in the `failed` phase
- **THEN** `candidates` does not list it and reports that phase with its recorded error and the `abandon` recovery

#### Scenario: Own landing whose merged tree differs

- **WHEN** a pull request's own landing is in the `tree-mismatch` phase
- **THEN** `candidates` does not list it and reports that phase with its recorded error and the `state --forget` recovery, and never advises `abandon`

#### Scenario: Unnamed stopped phase

- **WHEN** a pull request's own landing records a phase the listing does not know as open
- **THEN** `candidates` does not list it and reports the recorded phase
