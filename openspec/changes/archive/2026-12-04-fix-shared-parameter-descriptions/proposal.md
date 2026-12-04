# Proposal

## Why

`openspec/specs/tool-surface/spec.md` requires every parameter accepted by multiple tools to use one identical description that states only what the value is. The `change` parameter had three descriptions across the registered tools, and two tool-level descriptions repeated how to use `store`. The description test only compared `store`, so the drift passed CI.

## What Changes

- Describe `change` as `Change name.` on every tool that accepts it, matching the short noun-phrase tone of `Registered store id.`.
- Remove the store usage sentence from the `openspec_inspect` and `openspec_store_list` tool descriptions; the parameter keeps the single `Registered store id.` description.
- Describe `review` as `Configured review entry name; default draft.` and `report` as `The report described in the brief.` on `openspec_review` and `openspec_reviewer`. The reviewer tool joins the walk, so the two tools that share those parameters now have to agree; the longer `openspec_review` wording carried the dispose and waive conditions, which belong in the skill.
- Derive shared parameter names in `test/descriptions.test.mjs` from every name exposed by more than one tool except the ones the requirement keeps per-tool, assert one identical description per shared name, and assert no schema description carries `Pass store` or `Use it before asking for a store id`.
- Record the boundary in the spec: the uniformity rule covers parameters that keep the same meaning, and `action`, `scope`, `name`, `reason` and `approvedBy` are excepted and stay per-tool; every tool that enumerates an `action` must still name all of its accepted values.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `tool-surface`: the uniformity requirement now covers parameters that keep the same meaning across tools, and names the parameters that stay per-tool (`action`, `scope`, `name`, `reason`, `approvedBy`). The archived text covered every parameter accepted by more than one tool, but three tools describe `action` and `scope` differently on purpose, so the requirement and its guard disagreed.

## Impact

- `lib/tools/query.js`, `lib/tools/apply.js`, `lib/tools/worktree.js`, `lib/tools/write.js`, `lib/tools/review.js`: description strings only.
- `test/descriptions.test.mjs`: shared-parameter scan and the store-guidance guard.
- No parameter name, type, required flag, behavior, dependency, hook, coverage-baseline or `dist/` change.
