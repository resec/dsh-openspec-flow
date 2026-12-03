# Tasks

## 1. Unify the shared descriptions

- [x] 1.1 Describe `change` as `Change name.` on `openspec_inspect`, `openspec_apply_next`, `openspec_mark_task_done`, `openspec_archive`, `openspec_review` and `openspec_apply_worktree`.
- [x] 1.2 Remove the store usage sentence from the `openspec_inspect` and `openspec_store_list` descriptions, keeping `Registered store id.` on the parameter.
- [x] 1.3 Describe `review` and `report` the same way on `openspec_review` and `openspec_reviewer`, which the wider walk now compares.

## 2. Guard the surface

- [x] 2.1 Derive shared parameter names from every name exposed by more than one tool, minus the per-tool set the requirement names, and assert one identical description per shared name.
- [x] 2.2 Assert every per-tool name is still declared, carries a non-empty description on each tool that declares it, and keeps more than one wording, so the exclusion list cannot hide a missing description or absorb a name that had become uniform.
- [x] 2.3 Assert no schema description repeats `Pass store` or `Use it before asking for a store id`, walking the tool description, every parameter and every output field.
- [x] 2.4 Register `openspec_reviewer` in both walks so its `change` and `store` descriptions count and its schema is scanned for store guidance.
- [x] 2.5 Record the boundary as a `MODIFIED` `Shared parameter descriptions stay uniform and short` requirement, with a scenario for the per-tool parameters.
- [x] 2.6 Confirm the guard fails when one `change` description is reverted: restoring `Change name; required for the change lock scope.` on `openspec_apply_worktree` failed `shared parameter descriptions are uniform` with `openspec_apply_worktree.parameters.change differs from openspec_inspect.parameters.change`.

## 3. Verify

- [x] 3.1 Run `node --test test/descriptions.test.mjs`: 6 passed, 0 failed.
- [x] 3.2 Run `openspec validate fix-shared-parameter-descriptions --strict` (valid), `npm run openspec:check` (163 passed, 0 failed) and `npm run verify -- --base refs/remotes/origin/main` (1857 passed, 0 failed; line 98.71%, branch 93.72%, function 99.29%; new code 100.00% line).
