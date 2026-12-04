# Tasks

## 1. Prompt

- [x] 1.1 Rewrite the landing-phase list of the scheduled prompt in `docs/pr-review.md` so the run resumes exactly one recorded phase and stops; give `prepared`, `reviewed`, `archive-pending`, `archive-failed`, `archived`, `push-pending` and `review-failed` one bullet each, keep the archive, push and finish steps inside `archive-pending`, and leave `pushed` to the cleanup paragraph that already finishes it. Verify every phase in `OPEN_PHASES` appears in the block with a `then stop`.
- [x] 1.2 Update the sentence after the prompt so a run that prepares, reviews, merges, archives, pushes, retries an archive or push failure, or finishes resumes from the recorded phase.
- [x] 1.3 Report the terminal failure phases from the preflight's `terminal` list before the landing branch, so a `tree-mismatch`, `failed` or `blocked` landing stops the run instead of being invisible to it.

## 2. Test

- [x] 2.1 Export `OPEN_PHASES` from `scripts/pr-review-land.mjs` and extend the documentation test in `test/pr-review-land.test.mjs` to assert the prompt bullets equal that set and each phase instruction contains `then stop`; verify `node --test test/pr-review-land.test.mjs` passes.
- [x] 2.2 Cover the `pushed` landing and the `terminal` list in the preflight test in `test/pr-review-watch.test.mjs`, and verify `node --test test/pr-review-watch.test.mjs` passes.
- [x] 2.3 Revert `docs/pr-review.md` with `git stash push -- docs/pr-review.md`, run `node --test test/pr-review-land.test.mjs`, confirm the documentation test fails, then restore it with `git stash pop`.

## 3. Verification

- [x] 3.1 Run `openspec validate fix-prompt-all-phases --strict`, `npm run openspec:check`, `npm run check:requirement-length`, `npm run layout:check`, `node scripts/check-pr-change.mjs --base refs/remotes/origin/main` and `npm run verify -- --base refs/remotes/origin/main` on Node 24 and verify they pass.
