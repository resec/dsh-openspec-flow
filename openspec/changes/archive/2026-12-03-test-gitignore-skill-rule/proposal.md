# Proposal

## Why

`contributor-workflow` requires the root `.gitignore` to ignore OpenSpec-generated skill directories matching `**/skills/openspec-*/`. The existing test `the root and nested ignore rules cover review records` reads that file but only pins `openspec/.review/`, so no test asserted the generated-skill rule: deleting that line left the whole suite green, a generated skill copy could then enter a pull request unnoticed, and the only guard left was the CI path check on already-added files.

## What Changes

- Read the root `.gitignore` in `test/repo-layout.test.mjs` and assert the `**/skills/openspec-*/` rule line is present, matched as a pattern rather than as a whole-file text.
- Prove the rule works: replay the captured ignore rules into a throwaway `git init` root and assert `git check-ignore --no-index` reports that exact rule for `.dsh/skills/openspec-propose/SKILL.md`, while the repository's own `skills/openspec-propose/SKILL.md` stays trackable.
- Confirm the new test fails when the rule line is removed and when the root-skill negation is removed, and stays green when the line moves inside the file.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. The `Generated OpenSpec skills stay untracked` requirement already states the ignore rule and the root-skill exception; only the guard was missing, so this change sets `skip_specs: true`.

## Impact

- `test/repo-layout.test.mjs`: one test, one helper and the temp-fixture teardown registration.
- No `.gitignore`, workflow, dependency, hook, coverage-baseline or `dist/` change; no product code changes.
