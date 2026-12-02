# Proposal

## Why

`scripts/check-generated-skills.mjs` builds its pull-request set with `git diff --name-only --diff-filter=AM`, so a pure rename (`R`) never reaches `classifyGeneratedSkill`. `git mv skills/openspec-propose/SKILL.md .agents/skills/openspec-propose/SKILL.md` therefore commits a generated skill copy and the check still prints `generated skill check: ok` with exit code 0. Issue #247 records this as ledger item RF-0013.

## What Changes

- Select renames in the pull-request diff (`--diff-filter=AMR`). `--name-only` reports a rename under its destination path, so the new path already enters the existing path and frontmatter classification; no other check logic changes.
- Cover the diff filter with fixture cases: an added copy, a modified copy, a rename into a generated path and a rename between the repository's root skills.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. The `contributor-workflow` requirement "Generated OpenSpec skills stay untracked" already says a pull request that adds a generated skill path "or a renamed copy" is rejected, and the scenario "A generated copy enters the diff" names the renamed copy. Only the implementation lagged, so this change sets `skip_specs: true`.

## Impact

- `scripts/check-generated-skills.mjs`: the diff filter of the `--base` path.
- `test/check-generated-skills.test.mjs`: a temporary-repository fixture and four diff cases, plus the existing unit cases unchanged.
- `CONTRIBUTING.md`: the sentence about what CI rejects now names renames.
- No spec, hook, workflow, dependency, coverage-baseline or `dist/` change.
