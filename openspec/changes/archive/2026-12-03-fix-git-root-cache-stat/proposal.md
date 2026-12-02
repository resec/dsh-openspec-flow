# Proposal

## Why

`gitCommonDir()` and `gitTopLevel()` cache successful resolutions in module-level
`Map`s keyed by project root, and the cache had no invalidation of its own: a
hit returned the stored path. `clearGitRootCache()` exists but no production
code calls it, so a stable path whose `.git` was replaced — a fresh `git init`,
a `.git` file that now names another gitdir — kept resolving to the previous
repository's common directory. Every review root, lock path and landed record of
the new repository was then read from and written to the old repository.

## What Changes

- Key each cache entry by a signature of `<projectRoot>/.git`: the `mtimeMs`,
  `ino` and `isDirectory()` of the entry, plus a hash of the file contents when
  `.git` is a file (a linked worktree or submodule, whose contents name the
  gitdir). A mismatched signature re-resolves with `git` and overwrites the
  entry; a failed re-resolution drops the entry instead of returning a stale
  path.
- Keep the exported signatures and return semantics: both functions still take
  `(projectRoot, run = spawnSync)`, still return an absolute path, and still
  return `undefined` outside git. `clearGitRootCache()` stays as the test seam
  and for callers that move a root.
- Add the cache tests: a replaced `.git` resolves the new repository, and a
  stable repository still resolves from the cache.
- Describe the signature in `docs/review.md` and guard the phrase in
  `test/review-doc.test.mjs`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. No spec requires the cache or its invalidation: the review documentation
spec only requires that `docs/review.md` describes the card lookup, and no
capability spec names the git root cache. The change therefore sets
`skip_specs: true`; the observable contract of `gitCommonDir()` — the common
directory of the repository a path belongs to, or `undefined` outside git — is
unchanged.

## Impact

- `lib/review/store.js`: the `.git` signature, the cache entries, and the two
  resolvers sharing one lookup helper.
- `test/review-store-root.test.mjs`: a replaced `.git` and a stable cache hit.
- `docs/review.md` and `test/review-doc.test.mjs`: the cache description.
- No payload, record format, dependency, workflow, hook, coverage-baseline or
  `dist/` change.
