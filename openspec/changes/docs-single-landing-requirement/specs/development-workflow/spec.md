## REMOVED Requirements

### Requirement: Labeled pull-request landing

**Reason**: This requirement restated a landing duty set that the repository already states elsewhere, and it stated only part of it: it never forbade adding or removing `mergeable`, squashing, forcing, creating a merge commit on `main` or touching a fork branch. `scripts/pr-review-land.mjs` implements the larger set, so the narrower copy read as permission for the omitted actions while the two texts could drift apart. Its landing steps are defined by `Label-authorized pull-request landing` in the `contributor-workflow` capability; its `The merged tree differs` cleanup is stated by `Maintainer controls review and archive` in that same capability, so no duty is lost with the duplicate removed.

**Migration**: None. Landing a labeled pull request is defined once by `Label-authorized pull-request landing`; a session that lands from this workflow applies that requirement. The merged-tree case also needs `Maintainer controls review and archive`, whose `The merged tree differs` scenario removes the PR checkout and its apply state first and runs another apply review on the merged tree before archive. Maintainer-authored pull requests keep their own flow in `Online local completion via pull request`, which needs no `mergeable` label.
