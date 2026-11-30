# Tasks

## 1. Confirm the definition and its duties

- [x] 1.1 Compare `Labeled pull-request landing` (development-workflow) with the two requirements that already carry its duties — `Label-authorized pull-request landing` (contributor-workflow) for the landing steps and `Maintainer controls review and archive` for the merged-tree cleanup — and confirm that pair covers every duty before removing the duplicate.
- [x] 1.2 Check each duty against `scripts/pr-review-land.mjs` and `scripts/push-landed.mjs`: `gh pr merge --rebase`, no label write, no squash, no merge commit, fork branch refused in `sync`, archive gated on the merged tree, force-free push.

## 2. Remove the duplicate

- [x] 2.1 Leave the contributor-workflow requirement as the single definition.
- [x] 2.2 Remove the development-workflow duplicate through a `REMOVED` delta whose Reason and Migration point at the definition.

## 3. Verify

- [x] 3.1 Run `npx openspec validate docs-single-landing-requirement --strict` — valid.
- [x] 3.2 Run `npm run openspec:check` — 119 passed, 0 failed.
- [x] 3.3 Run `node scripts/check-requirement-length.mjs` — ok.
- [x] 3.4 Run `npm run verify` on Node 24 — 1431 tests passed, 0 failed; the coverage gate reported no violations.
