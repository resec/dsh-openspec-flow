# Tasks

Every command below runs with the provisioned runtime first on PATH: `export PATH="$PWD/.cache/toolchain/node/bin:$PATH"` after task 0.2. The host default Node 26 satisfies the plugin's range but not the repository's primary major.

## 0. Provision the pinned runtime

- [x] 0.1 Set `coverage.baseline.json`'s `node.version` to `v24.22.3`, leaving `range` unchanged, because bootstrap resolves the version to download from this file and must be able to fetch it before the manifest changes; verify `node -e "const b=require('./coverage.baseline.json'); console.log(b.node.version, b.node.range)"` printing `v24.22.3 >=24.9.0`
- [x] 0.2 Run `./scripts/bootstrap.sh --deps-only`; it downloads 24.22.3 into the shared bucket, installs dependencies and writes the toolchain record; verify it exits 0 and `./scripts/bootstrap.sh --print-node-version` prints `24.22.3`
- [x] 0.3 Verify the bucket runtime: `.cache/toolchain/node/bin/node --version` prints `v24.22.3`, and `.cache/toolchain/node/bin/node -e "import('./scripts/node-version.mjs').then(m=>m.assertCurrentNode())"` exits 0 against the current manifest

## 1. Manifest and release label

- [x] 1.1 Set `version` to `0.10.1` and `engines` to `dsh: "=0.3.0-rc.1"` and `node: "^24.22.3 || >=26.13.1"` in `package.json`; verify `node -e "const p=require('./package.json'); console.log(p.version, p.engines.dsh, p.engines.node)"` printing `0.10.1 =0.3.0-rc.1 ^24.22.3 || >=26.13.1`
- [x] 1.2 Refresh `package-lock.json` with `npm install --package-lock-only`; verify `node -e "const p=require('./package-lock.json'); console.log(p.packages[''].version, p.packages[''].engines.dsh, p.packages[''].engines.node)"` matches 1.1 and `git diff --stat` shows only the root entry
- [x] 1.3 Set `metadata.generatedBy` in all five `skills/*/SKILL.md` files to `dsh-openspec-flow@0.10.1`; verify `grep -rn "generatedBy" skills/*/SKILL.md` reports `0.10.1` in every file

## 2. Node preflight follows the declared range

- [x] 2.1 Add the `^` comparator to `scripts/node-version.mjs` with the semantics design.md states, keeping every unknown comparator a `NodeRequirementError`; verify `node -e "import('./scripts/node-version.mjs').then(m=>console.log(m.satisfies('24.22.3','^24.22.3 || >=26.13.1'), m.satisfies('24.22.2','^24.22.3 || >=26.13.1'), m.satisfies('26.13.1','^24.22.3 || >=26.13.1')))"` printing `true false true`
- [x] 2.2 Update `test/node-version.test.mjs`: the caret range is accepted, a caret below the floor on the same major is rejected, a version on another major is rejected by the primary-major check, and a comparator the parser does not implement still throws; verify `node --test test/node-version.test.mjs` exits 0 on the provisioned runtime
- [x] 2.3 Update `test/contributor-docs.test.mjs` so the primary-major check reads the first alternative of the manifest range and the range check compares the documents' stated range with the manifest; verify `node --test test/contributor-docs.test.mjs` exits 0

## 3. Management-tool gate on the 0.3.0 registry

- [x] 3.1 Register the three management tools on the agent's scoped context when `/opsx-admin` opens and dispose them when the block closes, and drop the `{ when }` second argument from `lib/init.js`, `lib/tools/query.js` and the admin gate; verify `grep -rn "when:" lib/init.js lib/tools/query.js lib/admin.js` reports no tool-registration predicate
- [x] 3.2 Model per-agent tool layers in `test/fake-context.mjs` (global registrations plus each agent's scoped registrations, with disposers), replacing the `when` emulation; verify `node --test test/admin.test.mjs test/integration.test.mjs` exits 0
- [x] 3.3 Extend the admin tests so the block is closed at start, opens with the intent, and closes on `/opsx-admin off` and on idle, and rework the `visible()` helper in `test/integration.test.mjs` that also reads the `when` predicate; verify `node --test test/admin.test.mjs test/integration.test.mjs` exits 0

## 4. Reviewer and review-channel contracts

- [x] 4.1 Replace `ctx.tools.definitions()` with `ctx.tools.getAll()` in `reviewer.js` and update the corresponding fake-context member; verify `grep -n "definitions(" reviewer.js test/fake-context.mjs` returns nothing and `node --test test/review-reviewer.test.mjs` exits 0
- [x] 4.2 Declare `auth: 'anonymous'` on the review channel route in `lib/review/settings.js` and extend the route-shape test in `test/review-settings.test.mjs` to assert it; verify `node --test test/review-settings.test.mjs test/review-cards-endpoint.test.mjs` exits 0
- [x] 4.3 Keep the reviewer restriction on the preset scope and record the candidate-runtime result in design.md's verification section; verify no fallback path silently drops the restriction

## 5. Documented baseline and coverage baseline

- [x] 5.1 Update the DSH version, `engines.node` range and test-runtime lines in `README.md` (version-compatibility and test-runtime sections, not the measurement line in the verification section) and in `CONTRIBUTING.md`, rewrite the `engines.dsh`/`engines.node` bullet of `AGENTS.md` so it says the field mirrors the declared range rather than a floor, and add the dependency-or-engine landing note to the `AGENTS.md` OpenSpec workflow section; verify `grep -n "0.2.2-rc.2\|24.9.0" README.md CONTRIBUTING.md AGENTS.md` reports only the historical measurement line, `grep -n "change check refuses" AGENTS.md` reports the new note, and the `AGENTS.md` bullet no longer calls `engines.node` a floor
- [x] 5.2 Update `docs/upgrading-dsh-runtime.md`: the baseline block, the `engines.node` example and "下限提高时" wording, the upgrade-type table row that binds `coverage.config.json` to every Node change, the coupling table rows for `definitions()` / `register(tool, { when })` / the route auth, the ordered-edit and acceptance-checklist text; verify `grep -n "0.2.2-rc.2\|24.9.0\|definitions()\|register(tool, { when })\|下限\|下界" docs/upgrading-dsh-runtime.md` reports none of them
- [x] 5.3 Update the DSH baseline, the plugin version and the test-runtime lines in `docs/upgrading-openspec-cli.md`; verify `grep -n "0.2.2-rc.2\|24.9.0" docs/upgrading-openspec-cli.md` reports nothing and `grep -n "0.3.0-rc.1"` reports the baseline
- [x] 5.4 Regenerate `coverage.baseline.json` on Node 24.22.3 with `npm run coverage:baseline`; verify `node -e "const b=require('./coverage.baseline.json'); console.log(b.node.version, b.node.range)"` printing `v24.22.3 ^24.22.3 || >=26.13.1`

## 6. Candidate runtime and full verification

- [x] 6.1 Re-read the target tag's `packageManager` and the pin's three consumer sites (`lib/toolchain-record.js` with the `scripts/toolchain.mjs` re-export, `.github/workflows/ci.yml`, `docs/lab.md`) plus the contributor rule at `CONTRIBUTING.md:18`; verify the recorded `pnpm@11.28.5` still matches all four, and `node --test test/ci-workflow.test.mjs` exits 0
- [x] 6.2 Install `@deepseek-ai/dsh@0.3.0-rc.1` into a separate prefix; verify its `dsh --version` prints `0.3.0-rc.1`
- [x] 6.3 In an isolated `DSH_HOME`, add this working tree with `link:` and run `--dump-config`; verify the output contains `id: openspec-flow` and stderr has no `skipping profile bundle`
- [x] 6.4 Start the candidate profile on a spare port with that isolated home and smoke the plugin: verify the plugin mounts without a skipped-bundle diagnostic, and the review channel rejects a request without an admitted peer and answers with one; the model-facing catalog stays covered by `test/admin.test.mjs` and `test/integration.test.mjs`, because the user declined a paid model turn
- [x] 6.5 Run `npm run verify` and `npm run openspec:check` on the provisioned runtime; verify both exit 0

## Workflow follow-up

- Commit one group per commit, then run the apply review before archive.
- Landing: the change edits a `package.json` engine field, which `scripts/check-pr-change.mjs` refuses on every pull request, so it keeps the default apply worktree and then takes the deferred-land path of the change-check refusal requirement: after the apply review, run `npm run test:lab -- --mock-only`, land with `openspec_apply_worktree action=land approvedBy=user` once the user approves, record the deferred land with `node scripts/offline-land.mjs record --change upgrade-dsh-runtime-0-3-0-rc-1 --land <sha> --apply`, and publish with `node scripts/push-landed.mjs --push --offline`. That push carries the implementation and archive commits together and runs the pre-push validation and verification gates; without the record the landed-range gate refuses it.
- Release step outside this change: replace the global install with `@deepseek-ai/dsh@0.3.0-rc.1` (or the desktop update channel), restart the profile, then repack the bundle with `npm run bundle:pack --force`, reinstall it, and run the live smoke matrix from `docs/upgrading-dsh-runtime.md`.
