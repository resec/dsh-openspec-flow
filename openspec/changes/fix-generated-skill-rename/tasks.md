# Tasks

## 1. Select renames in the pull-request diff

- [x] 1.1 Change the `--base` diff filter in `scripts/check-generated-skills.mjs` from `AM` to `AMR`, with a comment recording that `--name-only` reports a rename under its destination path.

## 2. Guard the filter

- [x] 2.1 Add a temporary-git-repository fixture to `test/check-generated-skills.test.mjs` whose base commit holds a root `skills/openspec-propose/SKILL.md` and a generated `.dsh/skills/openspec-archive/SKILL.md`; create it with `initFixtureRepo` from `test/git-fixture.mjs`, so the `development-workflow` requirement that a fixture fail when `git init` writes to an inherited `GIT_DIR` still holds under `skip_specs: true`.
- [x] 2.2 Assert that an added copy, a modified copy and `git mv skills/openspec-propose/SKILL.md .agents/skills/openspec-propose/SKILL.md` each exit 1 with the destination path named, and that a rename between root skills exits 0.
- [x] 2.3 Confirm the rename case fails while the added and modified cases still pass when the filter is restored to `AM`.

## 3. Document the rejection

- [x] 3.1 Name renames in the CI sentence of the generated-skills section of `CONTRIBUTING.md`.

## 4. Verify

- [x] 4.1 Run `node --test test/check-generated-skills.test.mjs` on Node 24: 10 tests pass.
- [x] 4.2 Run `bash /tmp/b3/gates.sh fix-generated-skill-rename` after the implementation commit: strict validation, `npm run openspec:check`, the requirement-length gate, the generated-skills check, `check:pr` and `npm run verify` all pass.
