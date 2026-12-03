# Proposal

## Why

`lib/skill.js` built the skill body with `raw.slice(match[0].length).trim()`, so a loaded skill lost the indentation of its first line, any blank line between the frontmatter and the first heading, and the document's trailing newlines. The skill-provider spec states that a loaded skill returns "the instruction body that follows its frontmatter, unchanged", and a document whose body differs from the packaged text is no longer the document an author reviewed.

## What Changes

- Return the body verbatim: the slice after the frontmatter keeps every character, minus only the one newline that closes the frontmatter block (already consumed by the frontmatter match).
- Keep the malformed-document guard: a document whose body is empty or whitespace only is still rejected, so the "no instruction body" warning and skip path are unchanged.
- Add a test that writes a temporary skill document whose first body line is indented four spaces and whose body ends with two blank lines, and asserts the loaded body equals the source text character for character.
- Add the whitespace-only body to the malformed-document test and confirm the new body assertion fails against the previous `.trim()` line.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. The skill-provider requirement "Loaded bodies match the packaged documents" already requires an unchanged body; only the implementation trimmed it, so this change sets `skip_specs: true`.

## Impact

- `lib/skill.js`: the body slice and the emptiness guard in `parseSkillDocument`.
- `test/skill.test.mjs`: one new test plus one case in the malformed-document test.
- No packaged `skills/*/SKILL.md` text, provider candidate, rank, frontmatter, dependency, workflow, hook, coverage-baseline or `dist/` change.
