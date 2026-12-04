# Proposal

## Why

The requirement "Read surface is a single inspect entry" (`openspec/specs/tool-surface/spec.md:436`) says `openspec_inspect` selects one of `list`, `status`, `show`, `instructions`, `context`, `validate` or `worktree`, and `INSPECT_ACTIONS` in `lib/tools/query.js:874` lists the same seven. The scenario under it still says "Six reads share one entry" and its WHEN enumerates six reads with no worktree read, so an agent that reads only the scenario sees a tool surface one action smaller than the implementation.

## What Changes

- Retitle "Six reads share one entry" as "Seven reads share one entry". The numeral stays so the title keeps stating the size of the surface, and the new test makes a stale numeral fail.
- Add the seventh read to the WHEN and name the action of each read in parentheses, so the scenario maps every read to the `action` value the requirement lists and the count can be checked mechanically.
- Keep the requirement description, the THEN and the other two scenarios unchanged.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `tool-surface`: the "Read surface is a single inspect entry" requirement keeps its description, but the shared-entry scenario counts seven reads, includes the worktree read and maps each read to its action.

## Impact

- `openspec/specs/tool-surface/spec.md`: through the delta.
- `test/inspect.test.mjs`: one spec test that ties the scenario title, the scenario enumeration and the requirement list to the registered `action` enum.
- No code change: `lib/tools/query.js` already accepts the seven actions.
