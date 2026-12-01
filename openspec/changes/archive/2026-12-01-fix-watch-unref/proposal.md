# Proposal

## Why

`lib/review/watch.js` arms an `fs.watch` handle and unrefs only the debounce timer. A non-Host process that arms a draft round watch therefore keeps a referenced handle and stays alive until a report, an abandon or an unload, so a caller that only wanted the advisory notice never returns on its own. A script that arms the watch and ends is still running after several seconds; with the handle unref'd it exits once its other work is done.

## What Changes

- Arm the watch with `{ recursive: true, persistent: false }` and unref the handle when it arms; `stop` still closes it on a report, an abandon, an error or an unload. The option is what releases the loop on the declared `>=24.9.0` floor, where a recursive watch runs in JavaScript and its `unref()` does not reach the inner handles; the call covers the paths where the handle is not already unref'd.
- State the handle lifecycle in the `change-review` capability and guard it with two tests whose sensitivity differs: the fake-watcher test fails when the `unref()` call is removed, and the child-process test fails when both the arm option and the call are removed.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `change-review`: adds a requirement that an armed draft round watch releases its file-watcher handle and debounce timer so the process can exit.

## Impact

- `lib/review/watch.js`: the arm options `{ recursive: true, persistent: false }` and one `unref()` call after the watcher is created.
- `test/review-watch.test.mjs`: a watcher assertion that checks the arm options and the `unref()` call, and a child-process exit test.
- No change to the notice rules, the record files, `lock.js`, `review.js`, dependencies, workflows, hooks, the coverage baseline or `dist/`.
