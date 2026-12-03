# Tasks

## 1. Guard the ignore rule

- [x] 1.1 Read the root `.gitignore` in `test/repo-layout.test.mjs` and assert the `**/skills/openspec-*/` rule line, matching the pattern rather than the whole file.
- [x] 1.2 Replay the rules into a temporary `git init` root and assert `git check-ignore -v --no-index` names that rule for `.dsh/skills/openspec-propose/SKILL.md`.
- [x] 1.3 Assert `skills/openspec-propose/SKILL.md` stays trackable, so dropping the root-skill negation fails.
- [x] 1.4 Confirm the test fails when the rule line is removed, fails when the negation is removed, and passes when the line only moves.

## 2. Verify

- [x] 2.1 Run `node --test test/repo-layout.test.mjs`.
- [x] 2.2 Run the failure checks against a temporary copy of `.gitignore` and restore it, leaving the working tree with the test change only.
- [x] 2.3 Run `openspec validate test-gitignore-skill-rule --strict`, `npm run openspec:check` and `npm run verify` after the test commit, and record the test summary and the coverage verdict.
