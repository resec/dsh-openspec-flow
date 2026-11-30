# Proposal

## Why

`development-workflow` requires the `landCommit..archiveCommit` diff to touch only the archived change, its former directory and `openspec/specs/`. `scripts/push-landed.mjs` accepted any path under `openspec/changes/archive/`, so an archive commit that also rewrote another archived change passed the check and reached `origin/main` unreviewed. `docs/land-push.md` described that wider check instead of the spec.

## What Changes

- Accept only the landed manifest's own archived directory — `openspec/changes/archive/<date>-<change>/`, or the bare change name when the name already carries a date prefix — plus `openspec/specs/` and deletions under the change's former directory. The directory name is classified by the rule the land step already exports (`isArchiveDirectoryName` in `lib/worktree/land.js`) instead of a second copy, so a landing this repository accepts cannot produce an archive commit this script refuses.
- Name the offending path when another archived change's directory is touched.
- Align the check description in `docs/land-push.md` with the narrowed rule.
- Cover both directions in `test/push-landed.test.mjs`: a normal archive (own directory and specs) passes, an archive that also edits another archived change is refused; and a change whose name already carries a date prefix lands under its bare name while a directory adding a second date prefix is refused.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. The `development-workflow` requirement already says "touch only the archived change, its former directory and `openspec/specs/`"; only the implementation and its description were wider, so this change sets `skip_specs: true`.

## Impact

- `scripts/push-landed.mjs`: the archive-path whitelist, now delegating to `isArchiveDirectoryName` in `lib/worktree/land.js`.
- `docs/land-push.md`: the check description.
- `test/push-landed.test.mjs`: one refusal case, one acceptance case, and a date-prefixed acceptance/refusal pair.
- No manifest format, dependency, hook, coverage-baseline or `dist/` change.
