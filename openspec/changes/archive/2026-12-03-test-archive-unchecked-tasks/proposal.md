# Proposal

## Why

`development-workflow` requires that a change with incomplete tasks is not archived, and that an archived change with unchecked tasks blocks a push. The archive half was covered only indirectly: the existing cases assert a loosely worded refusal or drive a fake CLI, so nothing pinned which layer refuses, what the refusal says, or that a refused archive leaves the project untouched.

Checking the layers shows they differ. The bundled CLI reports a change with an unchecked task as valid and archives it when asked, so the archive refusal is the plugin's own task-count gate in `lib/archive.js`. The archived-change push refusal, by contrast, is the CLI's `validate --archived --strict`. A behavioural case therefore has to drive the real CLI through the tool, so the counted task state comes from a real `tasks.md` rather than from a projected verdict.

## What Changes

- Add `test/archive-unchecked.test.mjs`, which builds a minimal project with one active change and drives `openspec_archive` against the real bundled CLI.
- Assert the refusal names the change and counts the unchecked tasks, and that a refused archive leaves the task file, the active change and the archive directory untouched.
- Add the control: with the same task checked, the same path archives and merges the delta spec.
- Confirm both directions bite: checking the task makes the refusal case fail, and removing the plugin's task gate makes it fail with "Missing expected rejection".

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. `development-workflow` already requires that an incomplete change is not archived; only the behavioural coverage was missing, so this change sets `skip_specs: true`.

## Impact

- `test/archive-unchecked.test.mjs`: the new file, three cases.
- No production code, spec, doc, dependency, workflow, hook, coverage-baseline or `dist/` change.
