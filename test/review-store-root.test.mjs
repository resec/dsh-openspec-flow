import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  clearGitRootCache, ensureReviewIgnored, gitCommonDir, gitTopLevel, legacyReviewDirectory, reviewDirectory, reviewRecordName, reviewRoot,
} from '../lib/review/store.js'
import { initFixtureRepo } from './git-fixture.mjs'

const roots = []

// Whole seconds are exactly representable both as an `mtimeMs` double and as the
// value `utimesSync` writes, so a restored timestamp compares equal on every
// filesystem and the tests below stay isolated to the signature component they
// are named for.
const PINNED_SECONDS = 1_700_000_000

/**
 * Pin an entry's timestamps to whole seconds and assert the round trip held.
 * @param path - the `.git` file or directory.
 */
function pinTimestamps(path) {
  utimesSync(path, PINNED_SECONDS, PINNED_SECONDS)
  assert.equal(statSync(path).mtimeMs, PINNED_SECONDS * 1000)
}

function temporary() {
  const root = mkdtempSync(join(tmpdir(), 'openspec-flow-store-root-'))
  roots.push(root)
  return root
}

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
}

function repository() {
  const root = temporary()
  initFixtureRepo(root, ['-q'])
  git(root, ['config', 'user.email', 'test@example.com'])
  git(root, ['config', 'user.name', 'Test'])
  writeFileSync(join(root, 'README.md'), 'root\n')
  git(root, ['add', 'README.md'])
  git(root, ['commit', '-qm', 'root'])
  return root
}

test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

test('a non-git project keeps the legacy root', () => {
  const root = temporary()
  assert.equal(reviewRoot(root), join(root, 'openspec', '.review'))
  assert.equal(reviewDirectory(root, null, 'demo'), join(root, 'openspec', '.review', 'local#demo'))
})

test('a git project uses the common directory', () => {
  const root = repository()
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  assert.equal(reviewRoot(root), join(common, 'openspec-flow', 'review'))
  assert.equal(reviewDirectory(root, null, 'demo'), join(common, 'openspec-flow', 'review', 'local#demo'))
})

test('a linked worktree resolves the same record as the main worktree', () => {
  const root = repository()
  const linked = join(temporary(), 'linked')
  git(root, ['worktree', 'add', '-q', linked, '-b', 'linked'])
  assert.equal(reviewDirectory(linked, null, 'demo'), reviewDirectory(root, null, 'demo'))
})

test('two nested roots with the same change get distinct records', () => {
  const root = repository()
  const left = join(root, 'left')
  const right = join(root, 'right')
  mkdirSync(left)
  mkdirSync(right)
  const first = reviewDirectory(left, null, 'demo')
  const second = reviewDirectory(right, null, 'demo')
  assert.notEqual(first, second)
  assert.match(first, /local#demo@root-[0-9a-f]{12}$/u)
  assert.match(second, /local#demo@root-[0-9a-f]{12}$/u)
})

test('a legacy record is copied once and a removed shared record stays removed', () => {
  const root = repository()
  const legacy = legacyReviewDirectory(root, null, 'demo')
  mkdirSync(legacy, { recursive: true })
  writeFileSync(join(legacy, 'policy.json'), '{"change":"demo"}\n')
  const shared = reviewDirectory(root, null, 'demo')
  assert.ok(existsSync(join(shared, 'policy.json')))
  rmSync(shared, { recursive: true, force: true })
  assert.equal(reviewDirectory(root, null, 'demo'), shared)
  assert.equal(existsSync(shared), false)
})

test('the shared root skips the legacy ignore write', () => {
  const root = repository()
  const shared = reviewDirectory(root, null, 'demo')
  ensureReviewIgnored(root, shared)
  assert.equal(existsSync(join(root, 'openspec', '.gitignore')), false)
})

test('the legacy root keeps its ignore write', () => {
  const root = temporary()
  ensureReviewIgnored(root, join(root, 'openspec', '.review'))
  assert.match(execFileSync('cat', [join(root, 'openspec', '.gitignore')], { encoding: 'utf8' }), /^\.review\/$/mu)
})


test('a busy migration lock reports an actionable error', () => {
  const root = repository()
  const legacy = legacyReviewDirectory(root, null, 'demo')
  mkdirSync(legacy, { recursive: true })
  writeFileSync(join(legacy, 'policy.json'), '{}\n')
  const lock = join(reviewRoot(root), '.migrate', `${reviewRecordName(root, null, 'demo')}.lock`)
  mkdirSync(lock, { recursive: true })
  assert.throws(() => reviewDirectory(root, null, 'demo'), /migration is busy/u)
})


test('an existing shared record wins over the legacy copy', () => {
  const root = repository()
  const legacy = legacyReviewDirectory(root, null, 'demo')
  mkdirSync(legacy, { recursive: true })
  writeFileSync(join(legacy, 'policy.json'), 'legacy\n')
  const shared = reviewDirectory(root, null, 'demo')
  writeFileSync(join(shared, 'policy.json'), 'shared\n')
  writeFileSync(join(legacy, 'policy.json'), 'legacy-updated\n')
  assert.equal(reviewDirectory(root, null, 'demo'), shared)
  assert.equal(existsSync(shared), true)
  assert.match(execFileSync('cat', [join(shared, 'policy.json')], { encoding: 'utf8' }), /^shared$/mu)
  assert.deepEqual(readdirSync(join(reviewRoot(root), '.migrate')).filter((name) => name.includes('.tmp-')), [])
})

test('a symlinked nested root keeps a distinct record name', () => {
  const root = repository()
  const nested = join(root, 'nested')
  mkdirSync(nested)
  const link = join(root, 'link')
  symlinkSync(nested, link, 'dir')
  const viaLink = reviewDirectory(link, null, 'demo')
  const direct = reviewDirectory(nested, null, 'demo')
  assert.equal(viaLink, direct)
  assert.notEqual(viaLink, reviewDirectory(root, null, 'demo'))
})

test('git root resolution is cached per project root until cleared', () => {
  clearGitRootCache()
  const root = temporary()
  let calls = 0
  const run = (_command, args) => {
    calls += 1
    return { status: 0, stdout: args.includes('--git-common-dir') ? '/tmp/common\n' : '/tmp/top\n' }
  }
  assert.equal(gitCommonDir(root, run), '/tmp/common')
  assert.equal(gitCommonDir(root, run), '/tmp/common')
  assert.equal(calls, 1)
  assert.equal(gitTopLevel(root, run), '/tmp/top')
  assert.equal(gitTopLevel(root, run), '/tmp/top')
  assert.equal(calls, 2)
  clearGitRootCache()
  assert.equal(gitCommonDir(root, run), '/tmp/common')
  assert.equal(calls, 3)
})

test('an unchanged .git keeps the cached git root', () => {
  clearGitRootCache()
  const root = repository()
  let calls = 0
  const run = (...args) => {
    calls += 1
    return spawnSync(...args)
  }
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const top = git(root, ['rev-parse', '--show-toplevel'])
  assert.equal(gitCommonDir(root, run), common)
  assert.equal(gitCommonDir(root, run), common)
  assert.equal(calls, 1)
  assert.equal(gitTopLevel(root, run), top)
  assert.equal(gitTopLevel(root, run), top)
  assert.equal(calls, 2)
})

test('a replaced .git resolves the new repository', () => {
  clearGitRootCache()
  const root = repository()
  const before = gitCommonDir(root)
  assert.equal(before, git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
  assert.equal(gitTopLevel(root), git(root, ['rev-parse', '--show-toplevel']))

  const other = repository()
  const expected = git(other, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  assert.notEqual(expected, before)

  rmSync(join(root, '.git'), { recursive: true, force: true })
  writeFileSync(join(root, '.git'), `gitdir: ${join(other, '.git')}\n`)

  assert.equal(gitCommonDir(root), expected)

  let calls = 0
  const run = (...args) => {
    calls += 1
    return spawnSync(...args)
  }
  assert.equal(gitTopLevel(root, run), git(root, ['rev-parse', '--show-toplevel']))
  assert.equal(calls, 1)
})

test('a rewritten .git file with the recorded mtime resolves the new repository', () => {
  clearGitRootCache()
  const first = repository()
  const second = repository()
  const path = join(temporary(), 'linked')
  git(first, ['worktree', 'add', '-q', path, '-b', 'linked'])

  const dotGit = join(path, '.git')
  pinTimestamps(dotGit)
  assert.equal(gitCommonDir(path), join(first, '.git'))

  const recorded = statSync(dotGit)
  writeFileSync(dotGit, `gitdir: ${join(second, '.git')}\n`)
  pinTimestamps(dotGit)
  assert.equal(statSync(dotGit).ino, recorded.ino)

  assert.equal(gitCommonDir(path), join(second, '.git'))
})

test('a linked worktree re-added from another repository resolves the new common dir', () => {
  clearGitRootCache()
  const first = repository()
  const second = repository()
  const path = join(temporary(), 'linked')
  git(first, ['worktree', 'add', '-q', path, '-b', 'linked'])
  assert.equal(gitCommonDir(path), join(first, '.git'))

  git(first, ['worktree', 'remove', '--force', path])
  git(second, ['worktree', 'add', '-q', path, '-b', 'linked'])

  assert.equal(gitCommonDir(path), join(second, '.git'))
})

test('a .git directory replaced by another repository copy re-resolves', () => {
  clearGitRootCache()
  const root = repository()
  const other = repository()
  let calls = 0
  const run = (...args) => {
    calls += 1
    return spawnSync(...args)
  }
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const dotGit = join(root, '.git')
  pinTimestamps(dotGit)
  assert.equal(gitCommonDir(root, run), common)
  assert.equal(calls, 1)

  const recorded = statSync(dotGit)
  // Keep the old directory alive, so the replacement cannot land on the same
  // inode: `rmSync` + copy reuses it on Linux, and the case would then depend
  // on the mtime alone.
  renameSync(dotGit, join(temporary(), 'previous.git'))
  cpSync(join(other, '.git'), dotGit, { recursive: true, preserveTimestamps: true })
  pinTimestamps(dotGit)
  assert.notEqual(statSync(dotGit).ino, recorded.ino)

  assert.equal(gitCommonDir(root, run), common)
  assert.equal(calls, 2)
})

test('a touched .git file re-resolves the same repository', () => {
  clearGitRootCache()
  const first = repository()
  const path = join(temporary(), 'linked')
  git(first, ['worktree', 'add', '-q', path, '-b', 'linked'])
  let calls = 0
  const run = (...args) => {
    calls += 1
    return spawnSync(...args)
  }
  assert.equal(gitCommonDir(path, run), join(first, '.git'))
  assert.equal(calls, 1)

  const dotGit = join(path, '.git')
  const recorded = statSync(dotGit)
  utimesSync(dotGit, recorded.atimeMs / 1000, recorded.mtimeMs / 1000 + 5)
  assert.notEqual(statSync(dotGit).mtimeMs, recorded.mtimeMs)

  assert.equal(gitCommonDir(path, run), join(first, '.git'))
  assert.equal(calls, 2)
})

test('a touched .git directory re-resolves the same repository', () => {
  clearGitRootCache()
  const root = repository()
  let calls = 0
  const run = (...args) => {
    calls += 1
    return spawnSync(...args)
  }
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  assert.equal(gitCommonDir(root, run), common)
  assert.equal(calls, 1)

  const dotGit = join(root, '.git')
  const recorded = statSync(dotGit)
  utimesSync(dotGit, recorded.atimeMs / 1000, recorded.mtimeMs / 1000 + 5)
  assert.notEqual(statSync(dotGit).mtimeMs, recorded.mtimeMs)

  assert.equal(gitCommonDir(root, run), common)
  assert.equal(calls, 2)
})
