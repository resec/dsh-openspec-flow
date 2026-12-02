# Tasks

## 1. Correct the scenario

- [ ] 1.1 Retitle "Six reads share one entry" as "Seven reads share one entry" and add the worktree read to the WHEN, naming the action of each read.
- [ ] 1.2 Keep the requirement description, the THEN and the other two scenarios byte-identical to `openspec/specs/tool-surface/spec.md`.
- [ ] 1.3 Confirm `lib/tools/query.js` `INSPECT_ACTIONS` lists the same seven actions in the same order.

## 2. Guard the count

- [ ] 2.1 Assert in `test/inspect.test.mjs` that the requirement list, the scenario enumeration and the registered `action` enum agree, and that the title numeral equals their length.
- [ ] 2.2 Drop the worktree read from the scenario and confirm the assertion fails; restore it.

## 3. Verify

- [ ] 3.1 Run `npx openspec validate docs-inspect-seven-reads --strict`.
- [ ] 3.2 Run `npm run openspec:check`, `node scripts/check-requirement-length.mjs` and `node scripts/check-pr-change.mjs --base <origin/main>`.
- [ ] 3.3 Run `npm run verify`.
