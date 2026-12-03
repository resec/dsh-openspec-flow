# Tasks

## 1. Rewrite the messages

- [x] 1.1 Replace the internal change name in the archive refusal with the user-facing recovery: `openspec_apply_worktree action=land`, or `action=remove abandon=true` with `approvedBy` and a reason. Keep the deployment-dependency statement the `apply-worktree` requirement mandates, phrased as the plugin build that ships the land action, so the archived change name is what disappears, not the dependency.
- [x] 1.2 Drop the CLI wording from the four schema rejections and name a tool action — `openspec_new_change` — instead of a command; the missing-root case states the fail-closed reason and an action the caller can take instead of a repeated status call.

## 2. Guard the wording

- [x] 2.1 Drive the archive refusal, the missing-project-root rejection and all four schema rejections in `test/descriptions.test.mjs` (the create-time ones through the exported checks), then assert no `CLI` token, no bare `openspec <command>` and no change name tracked in `openspec/changes/archive/`; also assert the archive refusal names the land action, the full abandon call and the deployment dependency, and that the missing-root message states the fail-closed reason, names a reachable action and never sends the caller back to the status call.
- [x] 2.2 Confirm the new test fails against the previous messages.

## 3. Verify

- [x] 3.1 Run `node --test test/descriptions.test.mjs`, `node --test test/schema.test.mjs test/apply-worktree.test.mjs`.
- [x] 3.2 Run `node --test test/descriptions.test.mjs`, `npm run openspec:check` and `npm run verify`.
