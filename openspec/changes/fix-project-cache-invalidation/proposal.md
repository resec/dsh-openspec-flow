# Proposal

## Why

`isOpenSpecProject` keeps a positive result in `PROJECT_CACHE` and answers every later assembly from it, without looking at the filesystem again. A directory that loses its `openspec/` root — the user deletes the directory, or replaces it with a plain file — keeps the flow rule in the agent's system prompt for the rest of the process lifetime. The rule then tells the agent to drive every step through `openspec_*` tools in a directory that has no OpenSpec project.

The `flow-policy` spec already requires this: project membership is evaluated "at each prompt assembly", and an agent counts as a member when its working directory "contains an `openspec/` root". The cache answered a stale question, so only the implementation was incomplete.

## What Changes

- Record the `openspec/` entry's identity (`mtimeMs`, `ino`) next to each positive cache entry, and compare it before trusting the entry; an entry whose directory is gone or no longer a directory is dropped.
- Keep the positive probe to one `statSync` per assembly: the stat proves both that the entry is a directory and that it is the same directory the entry was recorded from, so the cache never grows a second probe chain on the hot path.
- Treat a non-directory `openspec` entry as no root, matching the spec's "an `openspec/` root".
- Cover the regression in `test/policy.test.mjs`: probe a project, delete its root (must turn false), recreate it (must turn true), and replace it with a same-named file (must stay false), plus the section text that follows the same transitions.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. `flow-policy` already requires the membership test to reflect the current working directory at every assembly; only the cached implementation failed to honour it, so this change sets `skip_specs: true`.

## Impact

- `lib/policy.js`: `PROJECT_CACHE`, a new signature helper, and `isOpenSpecProject`.
- `test/policy.test.mjs`: the invalidation, recreation, file-replacement and section-follow cases.
- No public signature, payload, dependency, workflow, hook, coverage-baseline or `dist/` change. `isOpenSpecProject` keeps returning `false` for a non-string or empty directory.
