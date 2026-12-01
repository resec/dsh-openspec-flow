# Tasks

## 1. Forward arguments whole

- [x] 1.1 Replace the `PASSTHROUGH` string in `scripts/bootstrap.sh` with positional words moved to the tail of `"$@"`, and exec `scripts/bootstrap.mjs` with `"$@"`.
- [x] 1.2 Confirm the `set -u` path still handles an absent `--node-mirror` value and an empty passthrough list; `test/bootstrap.test.mjs` asserts status 2 and `--node-mirror needs a value` for the absent value, and that a paired `--node-mirror URL` is consumed before the remaining words reach the entrypoint.

## 2. Guard the forwarding

- [x] 2.1 Assert in `test/bootstrap.test.mjs` that an argument with a space reaches the entrypoint as one word, before and after `--`.
- [x] 2.2 Assert that `--playwright-host` keeps a value with a space in the same argument.
- [x] 2.3 Confirm both tests fail with the previous `scripts/bootstrap.sh`.
- [x] 2.4 Assert the pre-separator form `--playwright-host "https://mirror.example/a b" --bogus` as well, so the `*)` branch that must keep two consecutive words in order and keep the value bound is exercised; the test distinguishes splitting because a split value makes the stray word `b` the unknown option.

## 3. Verify

- [x] 3.1 Run `node --test test/bootstrap.test.mjs` on the committed tree: 45 tests, 45 pass, 0 fail.
- [x] 3.2 Run `openspec validate fix-bootstrap-quoting --strict` (valid), `npm run openspec:check` (161 passed, 0 failed; change metadata gate ok), `node scripts/check-requirement-length.mjs` (ok), `node scripts/check-generated-skills.mjs --base refs/remotes/origin/main` (ok) and `npm run verify` on Node v24.22.2 (1855 tests, 1855 pass, 0 fail; coverage plugin line 98.71%, branch 93.68%, function 99.29%, no violations).
