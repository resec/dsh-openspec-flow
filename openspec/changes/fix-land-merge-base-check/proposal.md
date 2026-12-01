# Proposal

## Why

`mergeLanding` fetched `origin/main` and required it to equal the recorded pre-merge main, but it dropped the `baseRefOid` that `gh pr view` had already returned, so the only evidence it compared was the ref it had just fetched itself. A reported base tip that disagreed with that fetch went unread. The merge command also ran without `--match-head-commit`, so the head could change between the last check and the merge, and only the post-merge tree check would notice, by which time main carried a tree nobody had reviewed.

## What Changes

- `merge` compares the base tip GitHub reports (`baseRefOid`) with the recorded pre-merge main in addition to the fresh `origin/main` fetch and its containment check, so a reported base that disagrees with the branch is refused too.
- The refusal names the two commits it compared, so it never claims a direction, and names the recovery the repository supports: `sync` and review again for a same-repository head, an author update for a fork. It does not call `gh pr merge`.
- `merge` passes `--match-head-commit <head>` with the reviewed head.
- `plan` output gains `baseRefOid` as the tip GitHub reported at plan time; `merge` re-reads the pull request after its fetch, so the gate never trusts the plan-time value. `docs/pr-review.md` describes both rules.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `pr-review-pipeline`: "Main moved before merge" states the fetch comparison and the reported-tip cross-check as two conditions, and no longer keys on an unfetched local ref; a new requirement pins the reviewed head with `--match-head-commit`.

## Impact

- `scripts/pr-review-land.mjs`: `evaluateLanding` returns `baseRefOid`; `mergeLanding` compares it and adds `--match-head-commit`.
- `test/pr-review-land.test.mjs`: the fake `gh` records merge arguments; the moved-main case no longer fetches; one new case asserts the merge flags.
- `docs/pr-review.md`: the `merge` step of the landing sequence.
- The fetch and the containment check stay where the `Rebase merge and merged-tree check` requirement puts them; this change adds the reported-tip comparison after them rather than replacing them.
