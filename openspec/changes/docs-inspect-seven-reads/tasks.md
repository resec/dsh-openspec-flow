# Tasks

## 1. Correct the scenario

- [x] 1.1 Retitle "Six reads share one entry" as "Seven reads share one entry" and add the worktree read to the WHEN, naming the action of each read.
- [x] 1.2 Keep the requirement description, the THEN and the other two scenarios byte-identical to `openspec/specs/tool-surface/spec.md`.
- [x] 1.3 Confirm `lib/tools/query.js` `INSPECT_ACTIONS` lists the same seven actions in the same order.

## 2. Guard the count

- [x] 2.1 Assert in `test/inspect.test.mjs` that the requirement list, the scenario enumeration and the registered `action` enum agree, and that the title numeral equals their length.
- [x] 2.2 Drop the worktree read from the scenario and confirm the assertion fails; retitle the scenario `Six reads share one entry` and confirm the numeral assertion fails; restore both.

## 3. Verify

- [x] 3.1 Run `npx openspec validate docs-inspect-seven-reads --strict` (change is valid).
- [x] 3.2 Run `npm run openspec:check` (190 passed, change metadata gate ok), `node scripts/check-requirement-length.mjs` (ok), `node scripts/check-generated-skills.mjs --base f76fc74f` (ok) and `node scripts/check-pr-change.mjs --base f76fc74f` (ok).
- [x] 3.3 Run `npm run verify` on Node v24.22.2: 1932 pass, 0 fail, coverage 98.79% line / 93.90% branch / 99.42% function, new code `n/a`, coverage gate `Violations: none`.
