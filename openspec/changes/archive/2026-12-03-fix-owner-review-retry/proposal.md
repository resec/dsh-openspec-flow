# Proposal

## Why

The owner-review spec requires a label write failure to leave review state unchanged and to be retried by a later reconcile. Reconcile inspects tracked pull requests plus open pull requests carrying the label, but cleanup dropped a closed pull request's watch entry as soon as `gh pr view --json state,mergedAt` reported it closed. When the remove-label write failed on a pull request that had just closed, the entry was gone by the next run: reconcile no longer listed the pull request and the label stayed on the merged pull request forever.

## What Changes

- Keep the watch entry of a tracked pull request whose `ownerReview` head is still recorded, because that field means the label is still on the pull request and its removal has not been confirmed. The entry is all the retry reads, so the checkout and the matching apply state are still removed.
- Reconcile then keeps finding the closed pull request through watch state and retries `gh pr edit --remove-label`; a success clears `ownerReview`, and the following cleanup drops the entry.
- Add a test that fails the first removal, runs cleanup between two reconciles, and asserts the retry succeeds once and is not repeated.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `pr-review-pipeline`: "Apply-state cleanup" keeps only the watch entry of a tracked pull request whose recorded `ownerReview` head still holds the label, and drops it once reconcile clears that field, with a scenario for the closed pull request whose removal failed. The existing requirement removes the checkout and entry unconditionally, so the exception needs a delta rather than a recorded deviation.

## Impact

- `scripts/pr-review-watch.mjs`: `cleanupClosedPullRequests` keeps the entry and removes the checkout and apply state of a PR with a recorded `ownerReview`.
- `test/pr-review-owner-review.test.mjs`: one reconcile/cleanup/reconcile test.
- `docs/pr-review.md`: the cleanup step and the apply-state section state what the exception keeps.
- No dependency, workflow, hook, coverage-baseline or `dist/` change; no direct main-spec edit, `openspec/specs/pr-review-pipeline/spec.md` gains the rewritten `Apply-state cleanup` requirement at archive.
