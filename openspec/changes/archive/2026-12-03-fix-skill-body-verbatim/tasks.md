# Tasks

## 1. Return the body verbatim

- [x] 1.1 Drop the `.trim()` from the body slice in `parseSkillDocument`, so the body keeps its leading indentation, blank lines and trailing newlines.
- [x] 1.2 Keep the "no instruction body" error for an empty or whitespace-only body.

## 2. Guard the contract

- [x] 2.1 Assert that a temporary skill document whose first body line is indented four spaces and whose body ends with two blank lines loads back character for character.
- [x] 2.2 Assert that a whitespace-only body is still rejected.
- [x] 2.3 Confirm the new body assertion fails against the previous `.trim()` line.

## 3. Verify

- [x] 3.1 Run `node --test test/skills.test.mjs test/skill*.test.mjs`.
- [x] 3.2 Run `/tmp/b3/gates.sh fix-skill-body-verbatim`: strict validate valid, `openspec:check` 190 passed, requirement-length gate ok, generated skills ok, `check:pr` ok, and `npm run verify` 1932 tests / 0 fail with coverage line 98.79%, branch 93.85%, function 99.42% and new code 100% line / 100% branch.
