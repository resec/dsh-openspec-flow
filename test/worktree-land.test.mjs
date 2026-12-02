import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'

import { CHANGE, cleanupFixtures, gitFixture, passDraft, passDraftConstructing, report, reviewDir, setup, call } from './review-fixtures.mjs'
import { readApplyState, writeApplyState } from '../lib/worktree/state.js'
import { gitCommonDir, sha256 } from '../lib/review/store.js'
import { acquireLock, lockPath, releaseLock } from '../lib/worktree/lock.js'
import {
  archiveStagingProblem,
  isArchiveDirectoryName,
  manifestPath,
  outsideArchiveScope,
} from '../lib/worktree/land.js'
import { removeSealRef, sealRefName } from '../lib/worktree/seal.js'
import { cleanupTempDirs, tempDir } from './temp.mjs'
import { initFixtureRepo } from './git-fixture.mjs'

test.after(cleanupFixtures)
test.after(cleanupTempDirs)

async function readyLand({ feature = false } = {}) {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  const fake = setup(root, undefined, { worktree: { enabled: true } })
  await passDraft(fake, root, run)
  const state = readApplyState(root, null, CHANGE)
  if (feature) {
    writeFileSync(join(state.worktree, 'feature.txt'), 'feature\n')
    run(['-C', state.worktree, 'add', 'feature.txt'])
    run(['-C', state.worktree, 'commit', '-m', 'feature work'])
  }
  await call(fake, 'openspec_review', {
    action: 'start', change: CHANGE, review: 'apply',
  })
  await call(fake, 'openspec_review', {
    action: 'self-report', change: CHANGE, review: 'apply', report: report(),
  })
  return { root, run, fake, state }
}

/** Promote the fixture's ready apply record to a `pr` beforeArchive entry. */
function promotePrGate(root) {
  const directory = reviewDir(root)
  const policy = JSON.parse(readFileSync(join(directory, 'policy.json'), 'utf8'))
  policy.reviews.pr = { ...policy.reviews.apply, object: 'tree' }
  policy.pipeline = { beforeApply: policy.pipeline?.beforeApply ?? 'draft', beforeArchive: 'pr' }
  writeFileSync(join(directory, 'policy.json'), `${JSON.stringify(policy, null, 2)}\n`)
  const apply = JSON.parse(readFileSync(join(directory, 'apply-review.json'), 'utf8'))
  const pr = { ...apply, review: 'pr' }
  writeFileSync(join(directory, 'pr-review.json'), `${JSON.stringify(pr, null, 2)}\n`)
  return pr
}

async function withOtherChangeLock(root, body) {
  const lock = await acquireLock(gitCommonDir(root), 'change', { change: 'other-change', timeoutMs: 1000 })
  try {
    return await body()
  } finally {
    releaseLock(lock)
  }
}

async function withGitRace(root, mode, run) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-land-race-'))
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' })
  assert.equal(realGit.status, 0, realGit.stderr)
  const wrapper = join(directory, 'git')
  const counter = join(directory, 'count')
  writeFileSync(wrapper, [
    '#!/bin/sh',
    'if [ "$1" = "-C" ] && [ "$2" = "$RACE_ROOT" ]; then',
    '  if [ "$3" = "rev-parse" ] && [ "$4" = "HEAD" ] && [ "$RACE_MODE" = "recheck" ]; then',
    '    count=$(cat "$RACE_COUNTER" 2>/dev/null || echo 0)',
    '    count=$((count + 1))',
    '    printf "%s\\n" "$count" > "$RACE_COUNTER"',
    '    if [ "$count" = "2" ]; then',
    '      "$REAL_GIT" -C "$2" commit --allow-empty -m "seal recheck" >/dev/null 2>&1',
    '    fi',
    '  fi',
    '  if [ "$3" = "merge" ] && [ "$4" = "--ff-only" ] && [ "$RACE_MODE" = "merge" ]; then',
    '    "$REAL_GIT" -C "$2" commit --allow-empty -m "seal merge" >/dev/null 2>&1',
    '  fi',
    '  if [ "$3" = "rev-parse" ] && [ "$4" = "HEAD^{tree}" ] && [ "$RACE_MODE" = "tree" ] && [ ! -e "$RACE_COUNTER" ]; then',
    '    : > "$RACE_COUNTER"',
    '    printf "concurrent\\n" > "$2/concurrent.txt"',
    '    "$REAL_GIT" -C "$2" add concurrent.txt >/dev/null 2>&1',
    '    "$REAL_GIT" -C "$2" commit -q -m "concurrent commit" >/dev/null 2>&1',
    '  fi',
    'fi',
    'exec "$REAL_GIT" "$@"',
    '',
  ].join('\n'), { mode: 0o755 })
  chmodSync(wrapper, 0o755)
  const saved = {}
  for (const key of ['PATH', 'REAL_GIT', 'RACE_ROOT', 'RACE_MODE', 'RACE_COUNTER']) {
    saved[key] = process.env[key]
  }
  process.env.PATH = `${directory}:${saved.PATH ?? ''}`
  process.env.REAL_GIT = realGit.stdout.trim()
  process.env.RACE_ROOT = root
  process.env.RACE_MODE = mode
  process.env.RACE_COUNTER = counter
  try {
    return await run()
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(directory, { recursive: true, force: true })
  }
}

async function prepareLegacyLanding({ archive = false } = {}) {
  const { root, run, fake, state } = await readyLand({ feature: true })
  const featureHead = run(['-C', state.worktree, 'rev-parse', 'HEAD'])
  rmSync(join(root, 'openspec', 'changes', CHANGE), { recursive: true, force: true })
  run(['-C', root, 'merge', '--no-ff', '-m', 'legacy land', state.branch])
  const landCommit = run(['rev-parse', 'HEAD'])
  let archiveCommit
  if (archive) {
    const archiveRoot = join(root, 'openspec', 'changes', 'archive')
    mkdirSync(archiveRoot, { recursive: true })
    run(['mv', `openspec/changes/${CHANGE}`, `openspec/changes/archive/2026-11-20-${CHANGE}`])
    run(['add', '-A', '--', 'openspec/changes'])
    run(['commit', '-m', 'legacy archive'])
    archiveCommit = run(['rev-parse', 'HEAD'])
  }
  const current = readApplyState(root, null, CHANGE)
  writeApplyState(root, null, CHANGE, { ...current, status: 'landing' })
  return { root, run, fake, state, featureHead, landCommit, archiveCommit }
}

test('land fast-forwards, archives, writes the manifest and marks archived', async () => {
  const { root, run, fake, state } = await readyLand()
  const landed = await call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  })
  assert.equal(landed.change, CHANGE)
  assert.equal(landed.landCommit, run(['rev-parse', `${landed.archiveCommit}^1`]))
  assert.equal(landed.mergeCommit, landed.landCommit)
  assert.equal(landed.root.path, root)
  assert.equal(landed.worktree, `.cache/openspec-flow/worktrees/local#${CHANGE}`)
  assert.equal(existsSync(join(root, landed.manifest)), true, 'the manifest path is relative to the root')
  assert.equal(run(['log', '-1', '--format=%P', landed.landCommit]).split(' ').length, 1)
  assert.equal(run(['rev-list', '--merges', `${state.baseCommit}..HEAD`]), '')
  assert.equal(run(['log', '-1', '--format=%s']), `chore(openspec): archive ${CHANGE}`)
  assert.equal(run(['log', '-1', '--format=%b']), `Landed from ${landed.landCommit}`)
  assert.equal(landed.archiveCommit, run(['rev-parse', 'HEAD']))
  assert.equal(existsSync(manifestPath(root, landed.landCommit)), true)
  const manifest = JSON.parse(readFileSync(manifestPath(root, landed.landCommit), 'utf8'))
  assert.equal(manifest.landCommit, landed.landCommit)
  assert.equal(manifest.landMode, 'fast-forward')
  assert.equal(manifest.mergeCommit, undefined)
  const landedState = readApplyState(root, null, CHANGE)
  assert.equal(landedState.status, 'archived')
  assert.equal(landedState.cleanup.worktreeRemoved, true)
  assert.equal(landedState.cleanup.branchRemoved, true)
  assert.equal(landed.cleanup.complete, true)
  assert.equal(existsSync(state.worktree), false)
  assert.equal(run(['branch', '--list', state.branch]), '')
  assert.equal(run(['status', '--porcelain']), '')
  assert.equal(run(['ls-tree', '-r', '--name-only', 'HEAD', `openspec/changes/${CHANGE}`]), '')
})

test('land advances main to a feature commit without a merge commit', async () => {
  const { root, run, fake, state } = await readyLand({ feature: true })
  const before = run(['rev-parse', 'HEAD'])
  const featureHead = run(['-C', state.worktree, 'rev-parse', 'HEAD'])
  const landed = await call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  })
  assert.equal(landed.landCommit, featureHead)
  assert.notEqual(landed.landCommit, before)
  assert.equal(run(['rev-parse', `${landed.landCommit}^1`]), state.sealedCommit)
  assert.equal(run(['rev-parse', `${state.sealedCommit}^1`]), before)
  assert.equal(run(['log', '-1', '--format=%P', landed.landCommit]).split(' ').length, 1)
  assert.equal(run(['rev-list', '--merges', `${before}..HEAD`]), '')
  assert.equal(run(['show', `${landed.landCommit}:feature.txt`]), 'feature')
  assert.equal(existsSync(join(root, 'feature.txt')), true)
})

test('land does not push to a remote', async () => {
  const { root, run, fake, state } = await readyLand()
  const bare = mkdtempSync(join(tmpdir(), 'dsh-land-remote-'))
  try {
    initFixtureRepo(bare, ['--bare', '-q'])
    const before = run(['rev-parse', 'HEAD'])
    run(['remote', 'add', 'origin', bare])
    run(['push', '-q', '-u', 'origin', 'main'])
    run(['push', '-q', 'origin', state.branch])
    const remoteRefs = () => spawnSync('git', ['ls-remote', bare], { encoding: 'utf8' }).stdout.trim()
    const refsBefore = remoteRefs()
    assert.match(refsBefore, /refs\/heads\/main/)
    assert.match(refsBefore, new RegExp(`refs/heads/${state.branch}`))
    const landed = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
    assert.equal(landed.cleanup.complete, true)
    assert.equal(readApplyState(root, null, CHANGE).status, 'archived')
    assert.notEqual(run(['rev-parse', 'HEAD']), before)
    assert.equal(remoteRefs(), refsBefore)
    const remoteMain = spawnSync('git', ['-C', bare, 'rev-parse', 'refs/heads/main'], { encoding: 'utf8' })
    assert.equal(remoteMain.status, 0, remoteMain.stderr)
    assert.equal(remoteMain.stdout.trim(), before)
    const remoteBranch = spawnSync('git', ['-C', bare, 'rev-parse', '--verify', `refs/heads/${state.branch}`], { encoding: 'utf8' })
    assert.equal(remoteBranch.status, 0, remoteBranch.stderr)
  } finally {
    rmSync(bare, { recursive: true, force: true })
  }
})

test('land resumes a legacy merge and records the legacy mode', async () => {
  const { root, run, fake, landCommit } = await prepareLegacyLanding()
  const landed = await call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  })
  assert.equal(landed.landCommit, landCommit)
  assert.equal(landed.mergeCommit, landCommit)
  assert.equal(landed.archiveCommit, run(['rev-parse', 'HEAD']))
  assert.equal(run(['log', '-1', '--format=%s']), `chore(openspec): archive ${CHANGE}`)
  assert.equal(run(['log', '-1', '--format=%b']), `Landed from ${landCommit}`)
  const manifest = JSON.parse(readFileSync(manifestPath(root, landCommit), 'utf8'))
  assert.equal(manifest.landMode, 'legacy-merge')
  assert.equal(manifest.landCommit, landCommit)
})

test('land resumes a legacy merge whose archive commit already exists', async () => {
  const { root, run, fake, landCommit, archiveCommit } = await prepareLegacyLanding({ archive: true })
  const landed = await call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  })
  assert.equal(landed.landCommit, landCommit)
  assert.equal(landed.archiveCommit, archiveCommit)
  assert.equal(run(['rev-parse', 'HEAD']), archiveCommit)
  const manifest = JSON.parse(readFileSync(manifestPath(root, landCommit), 'utf8'))
  assert.equal(manifest.landMode, 'legacy-merge')
  assert.equal(manifest.archiveCommit, archiveCommit)
})

test('land refuses without user approval', async () => {
  const { fake } = await readyLand()
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE }),
    /approvedBy/,
  )
})

test('remove is idempotent after land cleanup', async () => {
  const { root, fake, state } = await readyLand()
  await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  fake.ctx.workingDirectory.set({ id: 'review-test' }, root)
  const removed = await call(fake, 'openspec_apply_worktree', { action: 'remove', change: CHANGE })
  assert.equal(removed.removed, false)
  assert.equal(removed.branch, state.branch)
  assert.equal(removed.root.path, root)
  assert.equal(removed.path, `.cache/openspec-flow/worktrees/local#${CHANGE}`)
  assert.equal(existsSync(state.worktree), false)
  assert.notEqual(readApplyState(root, null, CHANGE), undefined)
})

// A checkout remove can actually delete. An archived state whose recorded
// checkout is gone counts as already cleaned up, so these two cases need a
// registered worktree to reach the removal path at all.
function removableCheckout(root) {
  const worktree = join(root, '.cache', 'openspec-flow', 'worktrees', `local#${CHANGE}`)
  const git = (...args) => spawnSync(
    'git',
    ['-C', root, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args],
    { encoding: 'utf8' },
  )
  initFixtureRepo(root, ['-q'])
  git('commit', '--allow-empty', '-q', '-m', 'initial')
  const baseCommit = git('rev-parse', 'HEAD').stdout.trim()
  const branch = `openspec/apply/${CHANGE}`
  assert.equal(git('branch', branch, baseCommit).status, 0)
  const added = git('worktree', 'add', '-q', worktree, branch)
  assert.equal(added.status, 0, added.stderr)
  return { worktree, baseCommit }
}

test('remove without an OpenSpec root keeps absolute paths and carries no root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-land-no-root-'))
  try {
    const { worktree, baseCommit } = removableCheckout(root)
    writeApplyState(root, null, CHANGE, {
      schemaVersion: 1,
      change: CHANGE,
      store: null,
      mainRoot: root,
      worktree,
      branch: `openspec/apply/${CHANGE}`,
      baseCommit,
      sealedCommit: null,
      status: 'archived',
      createdAt: '2026-01-01T00:00:00.000Z',
      lastUsedAt: '2026-01-01T00:00:00.000Z',
      lockToken: null,
      lockPid: null,
    })
    const fake = setup(root)
    const removed = await call(fake, 'openspec_apply_worktree', { action: 'remove', change: CHANGE })
    assert.equal(removed.removed, true)
    assert.equal('root' in removed, false)
    assert.equal(removed.path, worktree)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a failing root resolution still removes the checkout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-land-cli-failure-'))
  try {
    const { worktree, baseCommit } = removableCheckout(root)
    writeApplyState(root, null, CHANGE, {
      schemaVersion: 1,
      change: CHANGE,
      store: null,
      mainRoot: root,
      worktree,
      branch: `openspec/apply/${CHANGE}`,
      baseCommit,
      sealedCommit: null,
      status: 'archived',
      createdAt: '2026-01-01T00:00:00.000Z',
      lastUsedAt: '2026-01-01T00:00:00.000Z',
      lockToken: null,
      lockPid: null,
    })
    const fake = setup(root)
    // An aborted CLI call stands in for an unhealthy one: the removal needs
    // only fs and git, so it must still run and report absolute paths.
    const removed = await fake.tools.get('openspec_apply_worktree').execute(
      { action: 'remove', change: CHANGE },
      { agent: { id: 'review-test' }, signal: AbortSignal.abort(new Error('OpenSpec CLI is unavailable')) },
    )
    assert.equal(removed.removed, true, 'a failed resolution does not block the removal')
    assert.equal('root' in removed, false)
    assert.equal(removed.path, worktree)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("land proceeds while this process holds another change's lock", async () => {
  const { root, fake } = await readyLand()
  const landed = await withOtherChangeLock(root, () => call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  }))
  assert.equal(landed.change, CHANGE)
  assert.equal(readApplyState(root, null, CHANGE).status, 'archived')
})

test("a cleanup retry proceeds while this process holds another change's lock", async () => {
  const { root, run, fake, state } = await readyLand()
  const common = gitCommonDir(root)
  releaseLock({
    path: lockPath(common, 'change', { store: null, change: CHANGE }),
    owner: { token: state.lockToken },
    scope: 'change',
    commonDir: common,
  })
  rmSync(join(root, 'openspec', 'changes', CHANGE), { recursive: true, force: true })
  run(['merge', '--ff-only', state.branch])
  const fakeLand = 'd'.repeat(40)
  const path = manifestPath(root, fakeLand)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify({ change: CHANGE, store: null, landCommit: fakeLand, landMode: 'fast-forward', archiveCommit: 'e'.repeat(40) })}\n`)
  writeApplyState(root, null, CHANGE, {
    ...state, status: 'archived', cleanup: { worktreeRemoved: false, branchRemoved: false },
  })
  const retried = await withOtherChangeLock(root, () => call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  }))
  assert.equal(retried.cleanup.complete, true)
  assert.equal(existsSync(state.worktree), false)
})

test("remove proceeds while this process holds another change's lock", async () => {
  const { root, fake, state } = await readyLand()
  await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  fake.ctx.workingDirectory.set({ id: 'review-test' }, root)
  const removed = await withOtherChangeLock(root, () => call(fake, 'openspec_apply_worktree', {
    action: 'remove', change: CHANGE,
  }))
  assert.equal(removed.removed, false)
  assert.equal(removed.branch, state.branch)
})

test('remove keeps an archived state when no cleanup recorded the removed checkout', async () => {
  const { root, run, fake, state } = await readyLand()
  await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  const archived = readApplyState(root, null, CHANGE)
  delete archived.cleanup
  writeApplyState(root, null, CHANGE, archived)
  rmSync(state.worktree, { recursive: true, force: true })
  run(['update-ref', sealRefName(null, CHANGE), 'HEAD'])
  fake.ctx.workingDirectory.set({ id: 'review-test' }, root)
  const removed = await call(fake, 'openspec_apply_worktree', { action: 'remove', change: CHANGE })
  assert.equal(removed.removed, false)
  assert.equal(existsSync(state.worktree), false)
  assert.equal(readApplyState(root, null, CHANGE).status, 'archived')
  assert.equal(readApplyState(root, null, CHANGE).cleanup, undefined)
  assert.equal(run(['rev-parse', sealRefName(null, CHANGE)]), run(['rev-parse', 'HEAD']))
})

test('remove deletes an archived checkout that still exists and keeps the branch', async () => {
  const { root, run, fake, state } = await readyLand()
  await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  const archived = readApplyState(root, null, CHANGE)
  delete archived.cleanup
  writeApplyState(root, null, CHANGE, archived)
  run(['branch', state.branch, archived.baseCommit])
  run(['worktree', 'add', state.worktree, state.branch])
  run(['update-ref', sealRefName(null, CHANGE), archived.baseCommit])
  const branchHead = run(['rev-parse', `refs/heads/${state.branch}`])
  fake.ctx.workingDirectory.set({ id: 'review-test' }, root)
  const removed = await call(fake, 'openspec_apply_worktree', { action: 'remove', change: CHANGE })
  assert.equal(removed.removed, true)
  assert.equal(existsSync(state.worktree), false)
  assert.equal(readApplyState(root, null, CHANGE), undefined)
  assert.equal(run(['rev-parse', `refs/heads/${state.branch}`]), branchHead)
  assert.notEqual(spawnSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', sealRefName(null, CHANGE)]).status, 0)
})

test('remove keeps the state and the checkout when the archived branch is gone', async () => {
  const { root, run, fake, state } = await readyLand()
  await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  const archived = readApplyState(root, null, CHANGE)
  delete archived.cleanup
  writeApplyState(root, null, CHANGE, archived)
  run(['branch', state.branch, archived.baseCommit])
  run(['worktree', 'add', state.worktree, state.branch])
  run(['update-ref', sealRefName(null, CHANGE), archived.baseCommit])
  run(['update-ref', '-d', `refs/heads/${state.branch}`])
  fake.ctx.workingDirectory.set({ id: 'review-test' }, root)
  const removed = await call(fake, 'openspec_apply_worktree', { action: 'remove', change: CHANGE })
  assert.equal(removed.removed, false)
  assert.equal(existsSync(state.worktree), true)
  assert.equal(readApplyState(root, null, CHANGE).status, 'archived')
  const view = await call(fake, 'openspec_inspect', { action: 'worktree', change: CHANGE })
  assert.equal(view.status, 'repair-required')
  assert.equal(view.repair.action, 'cleanup')
})

test('remove keeps the state and the cleanup record when worktreeRemoved is false', async () => {
  const { root, fake, state } = await readyLand()
  await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  const archived = readApplyState(root, null, CHANGE)
  writeApplyState(root, null, CHANGE, { ...archived, cleanup: { worktreeRemoved: false, branchRemoved: false } })
  rmSync(state.worktree, { recursive: true, force: true })
  fake.ctx.workingDirectory.set({ id: 'review-test' }, root)
  const removed = await call(fake, 'openspec_apply_worktree', { action: 'remove', change: CHANGE })
  assert.equal(removed.removed, false)
  const kept = readApplyState(root, null, CHANGE)
  assert.equal(kept.status, 'archived')
  assert.deepEqual(kept.cleanup, { worktreeRemoved: false, branchRemoved: false })
})

test('remove keeps the state when worktreeRemoved is true and branchRemoved is false', async () => {
  const { root, run, fake, state } = await readyLand()
  await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  const archived = readApplyState(root, null, CHANGE)
  writeApplyState(root, null, CHANGE, { ...archived, cleanup: { worktreeRemoved: true, branchRemoved: false } })
  run(['branch', state.branch, 'HEAD'])
  fake.ctx.workingDirectory.set({ id: 'review-test' }, root)
  const removed = await call(fake, 'openspec_apply_worktree', { action: 'remove', change: CHANGE })
  assert.equal(removed.removed, false)
  const kept = readApplyState(root, null, CHANGE)
  assert.equal(kept.status, 'archived')
  assert.deepEqual(kept.cleanup, { worktreeRemoved: true, branchRemoved: false })
  assert.equal(run(['rev-parse', `refs/heads/${state.branch}`]), run(['rev-parse', 'HEAD']))
})

test('land works when apply review is disabled', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  const fake = setup(root, { draft: { enabled: true, reviewers: 0 }, apply: { enabled: false } }, { worktree: { enabled: true } })
  await passDraft(fake, root, run)
  const landed = await call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  })
  assert.equal(readApplyState(root, null, CHANGE).status, 'archived')
  assert.equal(landed.archiveCommit, run(['rev-parse', 'HEAD']))
  const manifest = JSON.parse(readFileSync(manifestPath(root, landed.landCommit), 'utf8'))
  assert.equal(manifest.store, null)
  assert.equal(manifest.applyReviewId, null)
  assert.equal(manifest.reviewRecordHash, null)
  assert.equal(manifest.landMode, 'fast-forward')
})

test('remove guards active and dirty checkouts', async () => {
  const { fake, state } = await readyLand()
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'remove', change: CHANGE }),
    /archived state or abandon/,
  )
  writeFileSync(join(state.worktree, 'dirty.txt'), 'dirty\n')
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', {
      action: 'remove', change: CHANGE, abandon: true, approvedBy: 'user', reason: 'cleaning',
    }),
    /clean worktree/,
  )
})

test('land refuses no git, no state, a foreign state and non-main', async () => {
  const plainRoot = tempDir('land-plain-')
  const plain = setup(plainRoot)
  await assert.rejects(
    call(plain, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /outside a git repository/,
  )
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  const fake = setup(root, undefined, { worktree: { enabled: true } })
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /active or landing state/,
  )
  const { writeApplyState } = await import('../lib/worktree/state.js')
  writeApplyState(root, null, CHANGE, {
    schemaVersion: 1, change: CHANGE, store: null, mainRoot: root,
    worktree: join(root, 'foreign'), branch: 'foreign', baseCommit: 'a'.repeat(40),
    sealedCommit: null, status: 'active', createdAt: new Date().toISOString(),
    lastUsedAt: new Date().toISOString(), lockToken: null, lockPid: null,
  })
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /plugin-created apply worktree/,
  )
})

test('land refuses a dirty main, dirty worktree, non-main and a worktree behind main', async () => {
  {
    const { root, run, fake } = await readyLand()
    run(['checkout', '-B', 'other'])
    await assert.rejects(call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }), /branch main/)
    writeFileSync(join(root, 'dirty.txt'), 'dirty\n')
    run(['checkout', '-B', 'main'])
    await assert.rejects(call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }), /clean main/)
  }
  {
    const { state, fake } = await readyLand()
    writeFileSync(join(state.worktree, 'dirty.txt'), 'dirty\n')
    await assert.rejects(call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }), /clean worktree/)
  }
  {
    const { root, run, fake } = await readyLand()
    writeFileSync(join(root, 'ahead.txt'), 'ahead\n')
    run(['add', 'ahead.txt'])
    run(['commit', '-m', 'main ahead'])
    await assert.rejects(call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }), /behind main/)
  }
})

test('land returns the fast-forward commit for an unchanged feature head', async () => {
  const { root, run, fake, state } = await readyLand()
  rmSync(join(root, 'openspec', 'changes', CHANGE), { recursive: true, force: true })
  run(['merge', '--ff-only', state.branch])
  const head = run(['rev-parse', 'HEAD'])
  const path = manifestPath(root, head)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify({ change: CHANGE, mergeCommit: head })}\n`)
  const result = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  assert.equal(result.landCommit, head)
  assert.equal(result.mergeCommit, head)
})

test('land rejects a non-linear feature history before updating main', async () => {
  const { root, run, fake, state } = await readyLand()
  const before = run(['rev-parse', 'HEAD'])
  run(['-C', state.worktree, 'checkout', '-b', 'side'])
  run(['-C', state.worktree, 'commit', '--allow-empty', '-m', 'side work'])
  run(['-C', state.worktree, 'checkout', state.branch])
  run(['-C', state.worktree, 'merge', '--no-ff', '-m', 'merge side', 'side'])
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /merge commits|linear/,
  )
  assert.equal(run(['rev-parse', 'HEAD']), before)
  assert.equal(readApplyState(root, null, CHANGE).status, 'active')
})

test('land refuses a worktree head that is not its branch tip before updating main', async () => {
  const { root, run, fake, state } = await readyLand()
  writeFileSync(join(state.worktree, 'feature.txt'), 'feature\n')
  run(['-C', state.worktree, 'add', 'feature.txt'])
  run(['-C', state.worktree, 'commit', '-m', 'feature work'])
  run(['-C', state.worktree, 'checkout', '--detach', 'HEAD~1'])
  const before = run(['rev-parse', 'HEAD'])
  const worktreeHead = run(['-C', state.worktree, 'rev-parse', 'HEAD'])
  assert.notEqual(run(['rev-parse', state.branch]), worktreeHead)
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /not the tip of its branch/,
  )
  assert.equal(run(['rev-parse', 'HEAD']), before)
  assert.equal(run(['-C', state.worktree, 'rev-parse', 'HEAD']), worktreeHead)
  assert.equal(readApplyState(root, null, CHANGE).status, 'active')
  assert.equal(existsSync(state.worktree), true)
  assert.equal(run(['branch', '--list', state.branch]).trim(), state.branch)
  assert.equal(existsSync(join(root, 'openspec', 'changes', CHANGE, 'proposal.md')), true)
  const record = JSON.parse(readFileSync(join(reviewDir(root), 'apply-review.json'), 'utf8'))
  assert.equal(record.rebaseReview, undefined)
})

test('land refuses a worktree head ahead of its branch before updating main', async () => {
  const { root, run, fake, state } = await readyLand()
  run(['-C', state.worktree, 'checkout', '--detach'])
  run(['-C', state.worktree, 'commit', '--allow-empty', '-m', 'detached work'])
  const before = run(['rev-parse', 'HEAD'])
  const worktreeHead = run(['-C', state.worktree, 'rev-parse', 'HEAD'])
  const branchTip = run(['rev-parse', state.branch])
  const error = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
    .then(() => null, (thrown) => thrown)
  // The refusal reads the same either way, so it names both heads and lets the
  // message work for a head behind the branch as well as one ahead of it.
  assert.match(error.message, /not the tip of its branch/)
  assert.ok(error.message.includes(worktreeHead), 'the refusal does not name the worktree head')
  assert.ok(error.message.includes(branchTip), 'the refusal does not name the branch tip')
  assert.equal(run(['rev-parse', 'HEAD']), before)
  assert.equal(readApplyState(root, null, CHANGE).status, 'active')
  assert.equal(existsSync(state.worktree), true)
  assert.equal(run(['branch', '--list', state.branch]).trim(), state.branch)
})

test('land rechecks main under the locks and preserves the moved head', async () => {
  const { root, run, fake, state } = await readyLand()
  const before = run(['rev-parse', 'HEAD'])
  await withGitRace(root, 'recheck', async () => {
    await assert.rejects(
      call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
      /behind main/,
    )
  })
  const after = run(['rev-parse', 'HEAD'])
  assert.notEqual(after, before)
  assert.equal(run(['log', '-1', '--format=%s']), 'seal recheck')
  assert.equal(existsSync(state.worktree), true)
  const current = readApplyState(root, null, CHANGE)
  assert.equal(current.status, 'active')
  assert.equal(typeof current.lockToken, 'string')
  const changeLock = join(root, '.git', 'openspec-flow', 'changes', 'local#add-dark-mode.lock.d')
  assert.equal(existsSync(changeLock), true, 'the fresh change lock must stay on disk')
  const owner = JSON.parse(readFileSync(join(changeLock, 'owner'), 'utf8'))
  assert.equal(owner.token, current.lockToken, 'the lock owner must be the active state token')
  assert.equal(owner.pid, current.lockPid, 'the lock owner must be the active state pid')
  const record = JSON.parse(readFileSync(join(reviewDir(root), 'apply-review.json'), 'utf8'))
  assert.equal(record.rebaseReview.mainHead, after)
})

test('a fast-forward race keeps the seal commit and records the marker', async () => {
  const { root, run, fake, state } = await readyLand()
  const before = run(['rev-parse', 'HEAD'])
  await withGitRace(root, 'merge', async () => {
    await assert.rejects(
      call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
      /fast-forward|merge|Not possible/i,
    )
  })
  const after = run(['rev-parse', 'HEAD'])
  assert.notEqual(after, before)
  assert.equal(run(['log', '-1', '--format=%s']), 'seal merge')
  assert.equal(run(['rev-list', '--merges', `${before}..HEAD`]), '')
  assert.equal(existsSync(state.worktree), true)
  const current = readApplyState(root, null, CHANGE)
  assert.equal(current.status, 'active')
  assert.equal(typeof current.lockToken, 'string')
  const changeLock = join(root, '.git', 'openspec-flow', 'changes', 'local#add-dark-mode.lock.d')
  assert.equal(existsSync(changeLock), true, 'the fresh change lock must stay on disk')
  const owner = JSON.parse(readFileSync(join(changeLock, 'owner'), 'utf8'))
  assert.equal(owner.token, current.lockToken, 'the lock owner must be the active state token')
  assert.equal(owner.pid, current.lockPid, 'the lock owner must be the active state pid')
  const record = JSON.parse(readFileSync(join(reviewDir(root), 'apply-review.json'), 'utf8'))
  assert.equal(record.rebaseReview.mainHead, after)
})

test('land refuses an unready apply review and a tree mismatch', async () => {
  {
    const { root, run } = gitFixture()
    run(['branch', '-M', 'main'])
    const fake = setup(root, undefined, { worktree: { enabled: true } })
    await passDraft(fake, root, run)
    await call(fake, 'openspec_review', { action: 'start', change: CHANGE, review: 'apply' })
    await assert.rejects(
      call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
      /apply review is not ready/,
    )
  }
  {
    const { state, fake, run } = await readyLand()
    writeFileSync(join(state.worktree, 'late.txt'), 'late\n')
    run(['-C', state.worktree, 'add', 'late.txt'])
    run(['-C', state.worktree, 'commit', '-m', 'late worktree change'])
    await assert.rejects(
      call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
      /not ready|does not match/,
    )
  }
})

test('land keeps a resumable state when the archive commit fails', async () => {
  const { root, run, fake } = await readyLand()
  const hook = join(root, '.git', 'hooks', 'pre-commit')
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /commit/,
  )
  assert.equal(readApplyState(root, null, CHANGE).status, 'landing')
  assert.match(run(['status', '--porcelain']), /openspec\/changes\/archive\//)
  rmSync(hook, { force: true })
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /empty git index before the archive commit/,
  )
  assert.equal(readApplyState(root, null, CHANGE).status, 'landing')
  run(['reset'])
  const retried = await call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  })
  assert.equal(retried.archiveCommit, run(['rev-parse', 'HEAD']))
  assert.equal(run(['log', '-1', '--format=%s']), `chore(openspec): archive ${CHANGE}`)
  assert.equal(run(['log', '-1', '--format=%b']), `Landed from ${retried.landCommit}`)
  assert.equal(run(['rev-list', '--count', `${retried.landCommit}..HEAD`]), '1')
  assert.equal(readApplyState(root, null, CHANGE).status, 'archived')
})

test('remove supports an approved abandon and refuses a missing state', async () => {
  const { root, fake, state } = await readyLand()
  const removed = await call(fake, 'openspec_apply_worktree', {
    action: 'remove', change: CHANGE, abandon: true, approvedBy: 'user', reason: 'stale trial',
  })
  assert.equal(removed.removed, true)
  assert.equal(existsSync(state.worktree), false)
  assert.equal(readApplyState(root, null, CHANGE), undefined)
  fake.ctx.workingDirectory.set({ id: 'review-test' }, root)
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'remove', change: CHANGE }),
    /no apply worktree state/,
  )
})

test('land refuses incomplete tasks and abandoned removal needs approval', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  writeFileSync(
    join(root, 'openspec', 'changes', CHANGE, 'tasks.md'),
    readFileSync(join(root, 'openspec', 'changes', CHANGE, 'tasks.md'), 'utf8').replace('- [x] 1.1', '- [ ] 1.1'),
  )
  run(['add', `openspec/changes/${CHANGE}`])
  run(['commit', '-m', 'incomplete tasks'])
  const fake = setup(root, undefined, { worktree: { enabled: true } })
  const { createOrReuseApplyWorktree } = await import('../lib/worktree/create.js')
  await createOrReuseApplyWorktree(fake.ctx, {
    mainRoot: root, store: null, change: CHANGE, sealCommit: run(['rev-parse', 'HEAD']),
    agent: { id: 'review-test' }, signal: new AbortController().signal,
  })
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /incomplete task/i,
  )
  const state = readApplyState(root, null, CHANGE)
  fake.ctx.workingDirectory.set({ id: 'review-test' }, root)
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'remove', change: CHANGE, abandon: true }),
    /abandon requires/,
  )
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'remove', change: CHANGE }),
    /archived state or abandon/,
  )
  assert.equal(readApplyState(root, null, CHANGE).worktree, state.worktree)
})

test('land and remove require a change and remove refuses a foreign state', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  const fake = setup(root, undefined, { worktree: { enabled: true } })
  await assert.rejects(call(fake, 'openspec_apply_worktree', { action: 'land', approvedBy: 'user' }), /requires a non-empty change/)
  await assert.rejects(call(fake, 'openspec_apply_worktree', { action: 'remove' }), /requires a non-empty change/)
  const { writeApplyState } = await import('../lib/worktree/state.js')
  writeApplyState(root, null, CHANGE, {
    schemaVersion: 1, change: CHANGE, store: null, mainRoot: root,
    worktree: join(root, 'foreign'), branch: 'foreign', baseCommit: 'a'.repeat(40),
    sealedCommit: null, status: 'active', createdAt: new Date().toISOString(),
    lastUsedAt: new Date().toISOString(), lockToken: null, lockPid: null,
  })
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'remove', change: CHANGE }),
    /plugin-created apply worktree/,
  )
})

test('land accepts a landing state and remove refuses a changed lock owner', async () => {
  const { root, fake, state } = await readyLand()
  const { writeApplyState } = await import('../lib/worktree/state.js')
  writeApplyState(root, null, CHANGE, { ...state, status: 'landing' })
  const landed = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  assert.equal(landed.change, CHANGE)
  const second = await readyLand()
  writeApplyState(second.root, null, CHANGE, { ...second.state, lockToken: 'wrong-token' })
  await assert.rejects(
    call(second.fake, 'openspec_apply_worktree', {
      action: 'remove', change: CHANGE, abandon: true, approvedBy: 'user', reason: 'cleanup',
    }),
    /changed owner|recover it/,
  )
})

test('a missing branch keeps a resumable active state and remove refuses no git', async () => {
  const { root, state, fake, run } = await readyLand()
  run(['-C', state.worktree, 'checkout', '--detach'])
  run(['branch', '-D', state.branch])
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /merge|not something we can merge/i,
  )
  assert.equal(readApplyState(root, null, CHANGE).status, 'active')
})

test('remove refuses outside git', async () => {
  const plainRoot = tempDir('remove-plain-')
  const plain = setup(plainRoot)
  await assert.rejects(
    call(plain, 'openspec_apply_worktree', { action: 'remove', change: CHANGE }),
    /outside a git repository/,
  )
})

test('a CLI archive without a result is refused', async () => {
  const { root, fake } = await readyLand()
  const original = fake.ctx.subprocess.spawn
  fake.ctx.subprocess.spawn = (spec) => {
    if (spec.argv.some((arg) => arg === 'archive')) {
      return {
        stdin: undefined,
        stdout: undefined,
        stderr: undefined,
        control: undefined,
        collected: {
          stdout: { readFrom: () => ({ text: '{"archive":null}' }) },
          stderr: { readFrom: () => ({ text: '' }) },
        },
        done: Promise.resolve({ exitCode: 0, signal: null }),
        terminate() {},
        waitForExit() {},
      }
    }
    return original(spec)
  }
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /no archive result/,
  )
  assert.equal(readApplyState(root, null, CHANGE).status, 'landing')
  fake.ctx.subprocess.spawn = original
  const retried = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  assert.equal(readApplyState(root, null, CHANGE).status, 'archived')
  assert.equal(typeof retried.archiveCommit, 'string')
})

test('land refuses an archived state and abandon needs a reason', async () => {
  const { root, fake, state } = await readyLand()
  const { writeApplyState } = await import('../lib/worktree/state.js')
  writeApplyState(root, null, CHANGE, { ...state, status: 'archived', lockToken: null, lockPid: null })
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /active or landing state/,
  )
  fake.ctx.workingDirectory.set({ id: 'review-test' }, root)
  writeApplyState(root, null, CHANGE, { ...state, status: 'active' })
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', {
      action: 'remove', change: CHANGE, abandon: true, approvedBy: 'user',
    }),
    /abandon requires/,
  )
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', {
      action: 'remove', change: CHANGE, abandon: true, approvedBy: 'user', reason: '   ',
    }),
    /abandon requires/,
  )
})

test('the worktree tool rejects an unknown action and recover outside git', async () => {
  const plainRoot = tempDir('worktree-tool-')
  const fake = setup(plainRoot)
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'bogus' }),
    /use recover, land or remove/,
  )
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'recover', scope: 'change', change: CHANGE, expectedOwner: 'x' }),
    /outside a git repository/,
  )
})

test('land refuses when apply review never started', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  const fake = setup(root, undefined, { worktree: { enabled: true } })
  await passDraft(fake, root, run)
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /apply review has not started/,
  )
})


test('a manifest write failure is retried after the archive commit', async () => {
  const { root, run, fake } = await readyLand()
  const landedDirectory = dirname(manifestPath(root, 'x'))
  mkdirSync(dirname(landedDirectory), { recursive: true })
  writeFileSync(landedDirectory, 'blocked')
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /EEXIST|ENOTDIR|not a directory/i,
  )
  assert.equal(readApplyState(root, null, CHANGE).status, 'landing')
  const manifests = () => (statSync(landedDirectory).isDirectory()
    ? readdirSync(landedDirectory).filter((name) => name.endsWith('.json'))
    : [])
  rmSync(landedDirectory, { force: true })
  const head = run(['rev-parse', 'HEAD'])
  const retried = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  assert.equal(readApplyState(root, null, CHANGE).status, 'archived')
  assert.equal(manifests().length, 1)
  assert.equal(run(['rev-parse', 'HEAD']), head)
  assert.equal(existsSync(manifestPath(root, retried.landCommit)), true)
})

test('land refuses a dead or mismatched change lock', async () => {
  {
    const { root, fake, state } = await readyLand()
    const { writeApplyState } = await import('../lib/worktree/state.js')
    writeApplyState(root, null, CHANGE, { ...state, lockPid: 999999 })
    await assert.rejects(
      call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
      /not owned/,
    )
  }
  {
    const { root, fake, state } = await readyLand()
    const path = join(root, '.git', 'openspec-flow', 'changes', 'local#add-dark-mode.lock.d', 'owner')
    const owner = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(path, `${JSON.stringify({ ...owner, pid: 999999 })}\n`)
    await assert.rejects(
      call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
      /dead process|recover/,
    )
  }
})

test('land treats a missing change lock as free', async () => {
  const { root, fake } = await readyLand()
  const lock = join(root, '.git', 'openspec-flow', 'changes', 'local#add-dark-mode.lock.d')
  const fs = await import('node:fs')
  fs.rmSync(lock, { recursive: true, force: true })
  const landed = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  assert.equal(readApplyState(root, null, CHANGE).status, 'archived')
  assert.equal(landed.change, CHANGE)
})

/** Leave the lifecycle lock to a dead process, as an interrupted land or archive would. */
function leaveDeadLifecycleLock(root) {
  const path = join(root, '.git', 'openspec-flow', 'lifecycle.lock.d')
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ schema: 1, token: 'dead', pid: 999999, at: new Date().toISOString() })}\n`)
  return path
}

test('land puts the released change lock back when the lifecycle lock cannot be taken', async () => {
  const { root, run, fake } = await readyLand()
  const changeLock = join(root, '.git', 'openspec-flow', 'changes', 'local#add-dark-mode.lock.d')
  const before = readApplyState(root, null, CHANGE)
  assert.equal(existsSync(changeLock), true)
  const mainHead = run(['rev-parse', 'HEAD'])
  const lifecycle = leaveDeadLifecycleLock(root)
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /dead process|recover/,
  )
  assert.equal(run(['rev-parse', 'HEAD']), mainHead)
  const after = readApplyState(root, null, CHANGE)
  assert.equal(after.status, 'active')
  assert.equal(after.lockToken, before.lockToken)
  assert.equal(after.lockPid, before.lockPid)
  assert.equal(existsSync(changeLock), true, 'the change lock is back on disk')
  const owner = JSON.parse(readFileSync(join(changeLock, 'owner'), 'utf8'))
  assert.equal(owner.token, after.lockToken)
  assert.equal(owner.pid, after.lockPid)
  rmSync(lifecycle, { recursive: true, force: true })
  const landed = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  assert.equal(landed.change, CHANGE)
  assert.equal(readApplyState(root, null, CHANGE).status, 'archived')
})

/** Write a lock owner file for the given token and process. */
function writeLockOwner(path, token, pid) {
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ schema: 1, token, pid, at: new Date().toISOString() })}\n`)
}

test('land keeps the pre-merge error when another owner took the released change lock', async () => {
  const { root, fake } = await readyLand()
  const changeLock = join(root, '.git', 'openspec-flow', 'changes', 'local#add-dark-mode.lock.d')
  const lifecycle = join(root, '.git', 'openspec-flow', 'lifecycle.lock.d')
  const before = readApplyState(root, null, CHANGE)
  // A live lifecycle owner parks land in its poll loop after the handover
  // released the change lock, so the test can take that lock first and then let
  // the handover fail on a dead lifecycle owner.
  writeLockOwner(lifecycle, 'live-lifecycle', process.pid)
  const landing = call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  landing.catch(() => {})
  try {
    const deadline = Date.now() + 10_000
    while (existsSync(changeLock) && Date.now() < deadline) await sleep(20)
    assert.equal(existsSync(changeLock), false, 'the handover released the change lock')
    writeLockOwner(changeLock, 'foreign-owner', process.pid)
    writeLockOwner(lifecycle, 'dead-lifecycle', 999999)
    const startedAt = Date.now()
    await assert.rejects(landing, (error) => {
      assert.match(error.message, /dead process/, 'the handover failure stays the reported error')
      assert.match(error.message, /another operation holds the change lock/, 'the new owner is reported too')
      assert.equal(error.cause?.message.includes('another operation holds the change lock'), true, 'the restore failure is the cause')
      return true
    })
    assert.ok(Date.now() - startedAt < 2_000, 'land reported without waiting')
    const owner = JSON.parse(readFileSync(join(changeLock, 'owner'), 'utf8'))
    assert.equal(owner.token, 'foreign-owner', 'the foreign lock is untouched')
    assert.deepEqual(readApplyState(root, null, CHANGE), before, 'the untouched state still names the apply owner')
  } finally {
    rmSync(lifecycle, { recursive: true, force: true })
    rmSync(changeLock, { recursive: true, force: true })
  }
})

test('land leaves a change lock that was missing before the handover missing', async () => {
  const { root, fake } = await readyLand()
  const changeLock = join(root, '.git', 'openspec-flow', 'changes', 'local#add-dark-mode.lock.d')
  const before = readApplyState(root, null, CHANGE)
  rmSync(changeLock, { recursive: true, force: true })
  const lifecycle = leaveDeadLifecycleLock(root)
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /dead process|recover/,
  )
  assert.deepEqual(readApplyState(root, null, CHANGE), before)
  assert.equal(existsSync(changeLock), false)
  rmSync(lifecycle, { recursive: true, force: true })
})

test('land refuses when strict validation fails', async () => {
  const { fake } = await readyLand()
  const original = fake.ctx.subprocess.spawn
  fake.ctx.subprocess.spawn = (spec) => {
    if (spec.argv.some((arg) => arg === 'validate')) {
      return {
        stdin: undefined,
        stdout: undefined,
        stderr: undefined,
        control: undefined,
        collected: {
          stdout: { readFrom: () => ({ text: '{"items":[{"valid":false}]}' }) },
          stderr: { readFrom: () => ({ text: '' }) },
        },
        done: Promise.resolve({ exitCode: 0, signal: null }),
        terminate() {},
        waitForExit() {},
      }
    }
    return original(spec)
  }
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /validate refused/,
  )
})


test('the shared archive operation honors skipSpecs', async () => {
  const { fixture } = await import('./review-fixtures.mjs')
  const root = fixture()
  const fake = setup(root)
  const archived = await call(fake, 'openspec_archive', { change: CHANGE, skipSpecs: true })
  assert.equal(archived.archived, true)
})

test('archive from main names land even when the worktree has commits', async () => {
  const { root, run, fake } = await readyLand()
  const state = readApplyState(root, null, CHANGE)
  writeFileSync(join(state.worktree, 'feature.txt'), 'feature\n')
  run(['-C', state.worktree, 'add', 'feature.txt'])
  run(['-C', state.worktree, 'commit', '-m', 'feature commit'])
  fake.ctx.workingDirectory.set({ id: 'review-test' }, root)
  await assert.rejects(
    call(fake, 'openspec_archive', { change: CHANGE }),
    /openspec_apply_worktree action=land/,
  )
})

test('archive observes a dead lifecycle lock', async () => {
  const { root } = gitFixture()
  const fake = setup(root, { draft: { enabled: false, reviewers: 0 }, apply: { enabled: false } })
  const path = join(root, '.git', 'openspec-flow', 'lifecycle.lock.d')
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ schema: 1, token: 'dead', pid: 999999, at: new Date().toISOString() })}\n`)
  await assert.rejects(
    call(fake, 'openspec_archive', { change: CHANGE }),
    /dead process|recover/,
  )
})

test('the tree guard refuses without resetting main', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  const before = run(['rev-parse', 'HEAD'])
  writeFileSync(join(root, 'extra.txt'), 'extra\n')
  run(['add', 'extra.txt'])
  run(['commit', '-m', 'extra'])
  const after = run(['rev-parse', 'HEAD'])
  const { assertLandedTree } = await import('../lib/worktree/land.js')
  assert.throws(() => assertLandedTree(root, 'not-the-current-tree'), /tree differs/)
  assert.equal(run(['rev-parse', 'HEAD']), after)
  assert.notEqual(before, after)
})

test('land fails after the fast-forward when a concurrent commit changes the tree', async () => {
  const { root, run, fake, state } = await readyLand()
  const before = run(['rev-parse', 'HEAD'])
  const featureHead = run(['-C', state.worktree, 'rev-parse', 'HEAD'])
  await withGitRace(root, 'tree', async () => {
    await assert.rejects(
      call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
      /tree differs from the required tree/,
    )
  })
  const after = run(['rev-parse', 'HEAD'])
  assert.notEqual(after, before)
  assert.notEqual(after, featureHead)
  assert.equal(run(['log', '-1', '--format=%s']), 'concurrent commit')
  const archiveRoot = join(root, 'openspec', 'changes', 'archive')
  const archived = existsSync(archiveRoot) ? readdirSync(archiveRoot) : []
  assert.equal(archived.some((name) => name.endsWith(`-${CHANGE}`)), false)
  assert.equal(existsSync(join(root, 'openspec', 'changes', CHANGE)), true)
  assert.equal(existsSync(manifestPath(root, featureHead)), false)
  assert.equal(existsSync(state.worktree), true)
  assert.equal(readApplyState(root, null, CHANGE).status, 'landing')
  assert.equal(existsSync(join(root, '.git', 'openspec-flow', 'changes', 'local#add-dark-mode.lock.d')), false)
  assert.equal(existsSync(join(root, '.git', 'openspec-flow', 'lifecycle.lock.d')), false)
})

test('land writes a rebase marker when the worktree is behind main', async () => {
  const { root, run, fake } = await readyLand()
  writeFileSync(join(root, 'ahead.txt'), 'ahead\n')
  run(['add', 'ahead.txt'])
  run(['commit', '-m', 'main ahead'])
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /behind main/,
  )
  const record = JSON.parse(readFileSync(join(reviewDir(root), 'apply-review.json'), 'utf8'))
  assert.equal(typeof record.rebaseReview?.treeSha, 'string')
  assert.equal(record.rebaseReview.mainHead, run(['rev-parse', 'HEAD']))
})

test('land uses a ready extra round tree after a rebase marker', async () => {
  const { root, run, fake } = await readyLand()
  const file = join(reviewDir(root), 'apply-review.json')
  const record = JSON.parse(readFileSync(file, 'utf8'))
  record.rebaseReview = {
    requiredAt: new Date().toISOString(),
    mainHead: record.baseCommit,
    worktreeHead: record.commitSha,
    treeSha: 'b'.repeat(40),
  }
  record.treeSha = 'b'.repeat(40)
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`)
  const opened = await call(fake, 'openspec_review', { action: 'resume', change: CHANGE, review: 'apply' })
  assert.equal(opened.roundToken, 'E1')
  await call(fake, 'openspec_review', { action: 'self-report', change: CHANGE, review: 'apply', report: report() })
  const landed = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  assert.equal(landed.cleanup.complete, true)
  const landedRecord = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(landedRecord.rebaseReview, undefined)
})

test('land retries only cleanup for an archived state with a manifest', async () => {
  const { root, run, fake, state } = await readyLand()
  const { writeApplyState } = await import('../lib/worktree/state.js')
  rmSync(join(root, 'openspec', 'changes', CHANGE), { recursive: true, force: true })
  run(['merge', '--ff-only', state.branch])
  const fakeLand = 'd'.repeat(40)
  const path = manifestPath(root, fakeLand)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify({ change: CHANGE, store: null, landCommit: fakeLand, landMode: 'fast-forward', archiveCommit: 'e'.repeat(40) })}\n`)
  writeApplyState(root, null, CHANGE, {
    ...state, status: 'archived', cleanup: { worktreeRemoved: false, branchRemoved: false },
  })
  const retried = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  assert.equal(retried.landCommit, fakeLand)
  assert.equal(retried.mergeCommit, fakeLand)
  assert.equal(retried.cleanup.complete, true)
  assert.equal(existsSync(state.worktree), false)
  const after = readApplyState(root, null, CHANGE)
  assert.equal(after.cleanup.worktreeRemoved, true)
  assert.equal(after.cleanup.branchRemoved, true)
  assert.equal(existsSync(path), true)
})

test('land uses the reviewed tree when the rebased tree is unchanged', async () => {
  const { root, fake } = await readyLand()
  const file = join(reviewDir(root), 'apply-review.json')
  const record = JSON.parse(readFileSync(file, 'utf8'))
  record.rebaseReview = {
    requiredAt: new Date().toISOString(),
    mainHead: record.baseCommit,
    worktreeHead: record.commitSha,
    treeSha: record.treeSha,
  }
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`)
  const landed = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  assert.equal(landed.cleanup.complete, true)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).rebaseReview, undefined)
})

test('a cleanup failure records the error and keeps the archived state', async () => {
  const { root, run, fake, state } = await readyLand()
  const { writeApplyState } = await import('../lib/worktree/state.js')
  const fakeMerge = 'd'.repeat(40)
  const path = manifestPath(root, fakeMerge)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify({ change: CHANGE, store: null, mergeCommit: fakeMerge, archiveCommit: 'e'.repeat(40) })}\n`)
  run(['checkout', '-b', 'unmerged-branch'])
  writeFileSync(join(root, 'unmerged.txt'), 'x\n')
  run(['add', 'unmerged.txt'])
  run(['commit', '-m', 'unmerged'])
  run(['checkout', 'main'])
  writeApplyState(root, null, CHANGE, {
    ...state,
    status: 'archived',
    worktree: join(root, '.cache', 'openspec-flow', 'worktrees', 'local#missing-worktree'),
    branch: 'unmerged-branch',
    lockToken: null,
    lockPid: null,
  })
  const retried = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  assert.equal(retried.cleanup.complete, false)
  assert.equal(typeof retried.cleanup.error, 'string')
  const after = readApplyState(root, null, CHANGE)
  assert.equal(after.status, 'archived')
  assert.equal(typeof after.cleanup.error, 'string')
})

test('a cleanup retry tolerates an already removed branch and checkout', async () => {
  const { root, fake, state } = await readyLand()
  const { writeApplyState } = await import('../lib/worktree/state.js')
  const fakeMerge = 'd'.repeat(40)
  const path = manifestPath(root, fakeMerge)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify({ change: CHANGE, store: null, mergeCommit: fakeMerge, archiveCommit: 'e'.repeat(40) })}\n`)
  writeApplyState(root, null, CHANGE, {
    ...state,
    status: 'archived',
    worktree: join(root, '.cache', 'openspec-flow', 'worktrees', 'local#missing-worktree'),
    branch: 'missing-branch',
    lockToken: null,
    lockPid: null,
  })
  const retried = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  assert.equal(retried.cleanup.complete, true)
  assert.equal(retried.cleanup.worktreeRemoved, true)
  assert.equal(retried.cleanup.branchRemoved, true)
})

test('a corrupt manifest and a completed cleanup refuse the retry', async () => {
  {
    const { root, fake, state } = await readyLand()
    const { writeApplyState } = await import('../lib/worktree/state.js')
    mkdirSync(join(root, '.git', 'openspec-flow', 'landed'), { recursive: true })
    writeFileSync(join(root, '.git', 'openspec-flow', 'landed', 'bad.json'), '{')
    writeApplyState(root, null, CHANGE, {
      ...state, status: 'archived', lockToken: null, lockPid: null,
    })
    await assert.rejects(
      call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
      /active or landing state/,
    )
  }
  {
    const { root, fake, state } = await readyLand()
    const { writeApplyState } = await import('../lib/worktree/state.js')
    const fakeMerge = 'f'.repeat(40)
    const path = manifestPath(root, fakeMerge)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify({ change: CHANGE, store: null, mergeCommit: fakeMerge, archiveCommit: 'e'.repeat(40) })}\n`)
    writeApplyState(root, null, CHANGE, {
      ...state,
      status: 'archived',
      lockToken: null,
      lockPid: null,
      cleanup: { worktreeRemoved: true, branchRemoved: true },
    })
    await assert.rejects(
      call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
      /active or landing state/,
    )
  }
})

test('land writes no marker when apply review is disabled', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  const fake = setup(root, { draft: { enabled: true, reviewers: 0 }, apply: { enabled: false } }, { worktree: { enabled: true } })
  await passDraft(fake, root, run)
  writeFileSync(join(root, 'ahead.txt'), 'ahead\n')
  run(['add', 'ahead.txt'])
  run(['commit', '-m', 'main ahead'])
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /behind main/,
  )
  assert.equal(existsSync(join(reviewDir(root), 'apply-review.json')), false)
})

test('land writes no marker for a foreign lock owner', async () => {
  const { root, run, fake } = await readyLand()
  writeFileSync(join(root, 'ahead.txt'), 'ahead\n')
  run(['add', 'ahead.txt'])
  run(['commit', '-m', 'main ahead'])
  const current = readApplyState(root, null, CHANGE)
  writeApplyState(root, null, CHANGE, { ...current, lockToken: 'foreign-token' })
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /not owned by this session/,
  )
  const record = JSON.parse(readFileSync(join(reviewDir(root), 'apply-review.json'), 'utf8'))
  assert.equal(record.rebaseReview, undefined)
})

test('land keeps the marker when the archive fails and records the pre-clear hash on success', async () => {
  {
    const { root, run, fake } = await readyLand()
    const file = join(reviewDir(root), 'apply-review.json')
    const record = JSON.parse(readFileSync(file, 'utf8'))
    record.rebaseReview = {
      requiredAt: new Date().toISOString(),
      mainHead: record.baseCommit,
      worktreeHead: record.commitSha,
      treeSha: 'b'.repeat(40),
    }
    record.treeSha = 'b'.repeat(40)
    writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`)
    await call(fake, 'openspec_review', { action: 'resume', change: CHANGE, review: 'apply' })
    await call(fake, 'openspec_review', { action: 'self-report', change: CHANGE, review: 'apply', report: report() })
    const hook = join(root, '.git', 'hooks', 'pre-commit')
    writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    await assert.rejects(
      call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
      /commit/,
    )
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).rebaseReview.treeSha, 'b'.repeat(40))
    rmSync(hook, { force: true })
  }
  {
    const { root, run, fake } = await readyLand()
    const file = join(reviewDir(root), 'apply-review.json')
    const record = JSON.parse(readFileSync(file, 'utf8'))
    record.rebaseReview = {
      requiredAt: new Date().toISOString(),
      mainHead: record.baseCommit,
      worktreeHead: record.commitSha,
      treeSha: 'b'.repeat(40),
    }
    record.treeSha = 'b'.repeat(40)
    writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`)
    await call(fake, 'openspec_review', { action: 'resume', change: CHANGE, review: 'apply' })
    await call(fake, 'openspec_review', { action: 'self-report', change: CHANGE, review: 'apply', report: report() })
    const before = sha256(readFileSync(file, 'utf8'))
    const landed = await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
    const manifest = JSON.parse(readFileSync(manifestPath(root, landed.landCommit), 'utf8'))
    assert.equal(manifest.reviewRecordHash, before)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).rebaseReview, undefined)
  }
})

test('land refuses while the extra round is not ready', async () => {
  const { root, fake } = await readyLand()
  const file = join(reviewDir(root), 'apply-review.json')
  const record = JSON.parse(readFileSync(file, 'utf8'))
  record.rebaseReview = {
    requiredAt: new Date().toISOString(),
    mainHead: record.baseCommit,
    worktreeHead: record.commitSha,
    treeSha: 'b'.repeat(40),
  }
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`)
  await call(fake, 'openspec_review', { action: 'resume', change: CHANGE, review: 'apply' })
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /rebase marker/,
  )
})

test('land writes no marker when the apply review never started', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  const fake = setup(root, undefined, { worktree: { enabled: true } })
  await passDraft(fake, root, run)
  writeFileSync(join(root, 'ahead.txt'), 'ahead\n')
  run(['add', 'ahead.txt'])
  run(['commit', '-m', 'main ahead'])
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /has not started/,
  )
  assert.equal(existsSync(join(reviewDir(root), 'apply-review.json')), false)
})


const landWorktreeApply = (root) => setup(root, undefined, { worktree: { enabled: true } })
const runBranch = (root) => spawnSync('git', ['-C', root, 'branch', '-M', 'main'])

async function landReady(root) {
  const fake = landWorktreeApply(root)
  await passDraftConstructing(fake, root)
  await call(fake, 'openspec_review', { action: 'start', change: CHANGE, review: 'apply' })
  await call(fake, 'openspec_review', {
    action: 'self-report', change: CHANGE, review: 'apply', report: report(),
  })
  return fake
}
test('land deletes the seal ref and leaves main clean', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  const fake = landWorktreeApply(root)
  await passDraftConstructing(fake, root)
  await call(fake, 'openspec_review', { action: 'start', change: CHANGE, review: 'apply' })
  await call(fake, 'openspec_review', {
    action: 'self-report', change: CHANGE, review: 'apply', report: report(),
  })
  assert.equal(run(['rev-parse', '--verify', sealRefName(null, CHANGE)]).length > 0, true)
  const landed = await call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  })
  assert.equal(landed.cleanup.complete, true)
  assert.notEqual(spawnSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', sealRefName(null, CHANGE)]).status, 0)
  assert.equal(run(['status', '--porcelain']), '')
})

test('land restores the planning copy when it fails before the merge', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  const fake = landWorktreeApply(root)
  await passDraftConstructing(fake, root)
  const state = readApplyState(root, null, CHANGE)
  await call(fake, 'openspec_review', { action: 'start', change: CHANGE, review: 'apply' })
  await call(fake, 'openspec_review', {
    action: 'self-report', change: CHANGE, review: 'apply', report: report(),
  })
  writeFileSync(join(state.worktree, 'dirty.txt'), 'dirty\n')
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /clean worktree/,
  )
  assert.equal(run(['rev-parse', 'HEAD']) !== state.baseCommit, true)
  assert.equal(readFileSync(join(root, 'openspec', 'changes', CHANGE, 'proposal.md'), 'utf8').length > 0, true)
  assert.match(run(['status', '--porcelain']), new RegExp(`openspec/changes/${CHANGE}`))
})

test('land restores a tracked modified ignore file and the fast-forward updates it', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  writeFileSync(join(root, 'openspec', '.gitignore'), '.review/\n')
  run(['add', 'openspec/.gitignore'])
  run(['commit', '-m', 'track the ignore file'])
  const fake = landWorktreeApply(root)
  await call(fake, 'openspec_review', { action: 'start', change: CHANGE, intent: 'Add a theme selector.' })
  await call(fake, 'openspec_review', {
    action: 'self-report', change: CHANGE, report: report(),
  })
  writeFileSync(join(root, 'openspec', '.gitignore'), '.review/\n# docs\n')
  await call(fake, 'openspec_apply_next', { change: CHANGE })
  const state = readApplyState(root, null, CHANGE)
  await call(fake, 'openspec_review', { action: 'start', change: CHANGE, review: 'apply' })
  await call(fake, 'openspec_review', {
    action: 'self-report', change: CHANGE, review: 'apply', report: report(),
  })
  await call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' })
  assert.equal(run(['show', 'HEAD:openspec/.gitignore']), '.review/\n# docs')
  assert.equal(run(['status', '--porcelain']), '')
  assert.equal(state.baseCommit.length, 40)
})

test('land refuses a main copy that differs from the seal', async () => {
  const { root } = gitFixture()
  runBranch(root)
  const fake = await landReady(root)
  writeFileSync(join(root, 'openspec', 'changes', CHANGE, 'proposal.md'), '# Changed in main\n')
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /differs from the seal/,
  )
})

test('land refuses a main file that is not in the seal', async () => {
  const { root } = gitFixture()
  runBranch(root)
  const fake = await landReady(root)
  writeFileSync(join(root, 'openspec', 'changes', CHANGE, 'extra.md'), 'extra\n')
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /not in the seal/,
  )
})

test('land restores a tracked deleted ignore file', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  writeFileSync(join(root, 'openspec', '.gitignore'), '.review/\n')
  run(['add', 'openspec/.gitignore'])
  run(['commit', '-m', 'track the ignore file'])
  const fake = await landReady(root)
  rmSync(join(root, 'openspec', '.gitignore'))
  const landed = await call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  })
  assert.equal(landed.cleanup.complete, true)
  assert.equal(readFileSync(join(root, 'openspec', '.gitignore'), 'utf8'), '.review/\n')
})

test('land refuses a tracked ignore file that differs from the seal', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  writeFileSync(join(root, 'openspec', '.gitignore'), '.review/\n')
  run(['add', 'openspec/.gitignore'])
  run(['commit', '-m', 'track the ignore file'])
  const fake = await landReady(root)
  writeFileSync(join(root, 'openspec', '.gitignore'), '.review/\n# later edit\n')
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /differs from the seal/,
  )
})

test('land removes an untracked ignore file staged by the seal', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  writeFileSync(join(root, 'openspec', '.gitignore'), '.review/\n')
  const fake = await landReady(root)
  const landed = await call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  })
  assert.equal(landed.cleanup.complete, true)
  assert.equal(run(['status', '--porcelain']), '')
  assert.equal(readFileSync(join(root, 'openspec', '.gitignore'), 'utf8'), '.review/\n')
})

test('land restores a tracked modified ignore file when it fails', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  writeFileSync(join(root, 'openspec', '.gitignore'), '.review/\n')
  run(['add', 'openspec/.gitignore'])
  run(['commit', '-m', 'track the ignore file'])
  writeFileSync(join(root, 'openspec', '.gitignore'), '.review/\n# docs\n')
  const fake = await landReady(root)
  const state = readApplyState(root, null, CHANGE)
  writeFileSync(join(state.worktree, 'dirty.txt'), 'dirty\n')
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /clean worktree/,
  )
  assert.equal(readFileSync(join(root, 'openspec', '.gitignore'), 'utf8'), '.review/\n# docs\n')
  assert.match(run(['status', '--porcelain']), /M openspec\/\.gitignore/)
})

test('removing a missing seal ref is a no-op', async () => {
  const { root } = gitFixture()
  removeSealRef(root, null, CHANGE)
  removeSealRef(root, null, CHANGE)
})

test('a refused abandon keeps the seal ref and the active state', async () => {
  const { root, fake, state } = await readyLand()
  writeFileSync(join(state.worktree, 'dirty.txt'), 'dirty\n')
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', {
      action: 'remove', change: CHANGE, abandon: true, approvedBy: 'user', reason: 'cleaning',
    }),
    /clean worktree/,
  )
  assert.equal(spawnSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', sealRefName(null, CHANGE)]).status, 0)
  assert.equal(readApplyState(root, null, CHANGE).status, 'active')
})

test('land lists every mismatching path in one refusal', async () => {
  const { root, run } = gitFixture()
  runBranch(root)
  const fake = await landReady(root)
  writeFileSync(join(root, 'openspec', 'changes', CHANGE, 'proposal.md'), '# Changed in main\n')
  writeFileSync(join(root, 'openspec', 'changes', CHANGE, 'extra.md'), 'extra\n')
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    (error) => /proposal\.md: content differs from the seal/.test(error.message)
      && /extra\.md: not in the seal/.test(error.message),
  )
})

test('land names a tracked modified planning file', async () => {
  const { root, run } = gitFixture()
  runBranch(root)
  const fake = await landReady(root)
  writeFileSync(join(root, 'openspec', 'changes', CHANGE, 'proposal.md'), '# tracked change\n')
  run(['add', `openspec/changes/${CHANGE}/proposal.md`])
  run(['commit', '-m', 'track the planning file'])
  writeFileSync(join(root, 'openspec', 'changes', CHANGE, 'proposal.md'), '# modified again\n')
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /clean main worktree[\s\S]*proposal\.md/,
  )
})

test('land refuses a mode change in the planning copy', async () => {
  const { root, run } = gitFixture()
  runBranch(root)
  const fake = await landReady(root)
  chmodSync(join(root, 'openspec', 'changes', CHANGE, 'proposal.md'), 0o755)
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /mode differs from the seal/,
  )
})

test('land restores a tracked deleted ignore file when it fails', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  writeFileSync(join(root, 'openspec', '.gitignore'), '.review/\n')
  run(['add', 'openspec/.gitignore'])
  run(['commit', '-m', 'track the ignore file'])
  const fake = await landReady(root)
  const state = readApplyState(root, null, CHANGE)
  rmSync(join(root, 'openspec', '.gitignore'))
  writeFileSync(join(state.worktree, 'dirty.txt'), 'dirty\n')
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /clean worktree/,
  )
  assert.equal(existsSync(join(root, 'openspec', '.gitignore')), false)
})

test('land refuses a state without a sealed commit', async () => {
  const { root } = gitFixture()
  runBranch(root)
  const fake = await landReady(root)
  const state = readApplyState(root, null, CHANGE)
  writeApplyState(root, null, CHANGE, { ...state, sealedCommit: null })
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /clean main worktree/,
  )
  assert.equal(readApplyState(root, null, CHANGE).status, 'active')
})

test('land leaves an unchanged tracked planning file in place when it fails', async () => {
  const { root, run } = gitFixture()
  run(['branch', '-M', 'main'])
  run(['add', `openspec/changes/${CHANGE}/.openspec.yaml`, `openspec/changes/${CHANGE}/proposal.md`])
  run(['commit', '-m', 'track two artifacts'])
  const fake = await landReady(root)
  const state = readApplyState(root, null, CHANGE)
  writeFileSync(join(state.worktree, 'dirty.txt'), 'dirty\n')
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /clean worktree/,
  )
  assert.equal(existsSync(join(root, 'openspec', 'changes', CHANGE, 'proposal.md')), true)
  assert.equal(run(['status', '--porcelain', '--', `openspec/changes/${CHANGE}/proposal.md`]), '')
})

test('the archive scope classifier separates allowed paths from foreign paths', () => {
  const allowed = [
    'openspec/changes/archive/2026-01-01-widget',
    'openspec/specs',
    'openspec/changes/widget',
  ]
  assert.deepEqual(outsideArchiveScope([
    'openspec/changes/archive/2026-01-01-widget/proposal.md',
    'openspec/specs/widget/spec.md',
    'openspec/changes/widget/proposal.md',
  ], allowed), [])
  assert.deepEqual(outsideArchiveScope([
    'openspec/changes/other/proposal.md',
    'notes.txt',
    'openspec/changes/archive/2026-01-01-other/proposal.md',
  ], allowed), [
    'openspec/changes/other/proposal.md',
    'notes.txt',
    'openspec/changes/archive/2026-01-01-other/proposal.md',
  ])
  assert.deepEqual(outsideArchiveScope([], allowed), [])
  assert.deepEqual(outsideArchiveScope([
    'openspec/changes/widget/old.md',
    'openspec/changes/archive/2026-01-01-widget/new.md',
  ], allowed), [])
})

test('land refuses a staged path before the fast-forward', async () => {
  const { root, run, fake } = await readyLand()
  const before = run(['rev-parse', 'HEAD'])
  mkdirSync(join(root, 'openspec', 'changes', 'other'), { recursive: true })
  writeFileSync(join(root, 'openspec', 'changes', 'other', 'proposal.md'), '# other\n')
  run(['add', 'openspec/changes/other/proposal.md'])
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /empty git index before landing/,
  )
  assert.equal(run(['rev-parse', 'HEAD']), before)
  assert.equal(readApplyState(root, null, CHANGE).status, 'active')
  assert.match(run(['status', '--porcelain']), /A  openspec\/changes\/other\/proposal\.md/)
})

test('an untracked planning file under another change does not block land', async () => {
  const { root, run, fake } = await readyLand()
  const other = join(root, 'openspec', 'changes', 'other')
  mkdirSync(other, { recursive: true })
  writeFileSync(join(other, 'proposal.md'), '# other\n')
  const landed = await call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  })
  assert.match(run(['status', '--porcelain']), /\?\? openspec\/changes\/other\//)
  const changed = run(['show', '--no-renames', '--name-only', '--format=', landed.archiveCommit]).split('\n').filter(Boolean)
  assert.equal(changed.some((path) => path.startsWith('openspec/changes/other/')), false)
  assert.ok(changed.some((path) => path.startsWith('openspec/changes/archive/')))
  assert.ok(changed.some((path) => path.startsWith('openspec/specs/')))
  assert.ok(changed.some((path) => path === `openspec/changes/${CHANGE}/proposal.md`))
})

test('a resumed archive commit with a foreign path refuses', async () => {
  const { root, run, fake } = await prepareLegacyLanding({ archive: true })
  writeFileSync(join(root, 'notes.txt'), 'foreign\n')
  run(['add', 'notes.txt'])
  run(['commit', '--amend', '--no-edit'])
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /changes paths outside/,
  )
  assert.equal(readApplyState(root, null, CHANGE).status, 'landing')
})

test("a resumed archive commit for another change's directory refuses", async () => {
  const { root, run, fake } = await prepareLegacyLanding()
  const other = join(root, 'openspec', 'changes', 'archive', '2026-11-21-other')
  mkdirSync(other, { recursive: true })
  writeFileSync(join(other, 'proposal.md'), '# other\n')
  run(['add', 'openspec/changes/archive/2026-11-21-other'])
  run(['commit', '-m', 'another archive'])
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /does not add exactly one archived directory/,
  )
  assert.equal(readApplyState(root, null, CHANGE).status, 'landing')
})

test('a resumed archive commit without an archived directory refuses', async () => {
  const { root, run, fake } = await prepareLegacyLanding()
  mkdirSync(join(root, 'openspec', 'specs', 'theme'), { recursive: true })
  writeFileSync(join(root, 'openspec', 'specs', 'theme', 'spec.md'), '# theme\n')
  run(['add', 'openspec/specs/theme/spec.md'])
  run(['commit', '-m', 'spec only'])
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /does not add exactly one archived directory/,
  )
  assert.equal(readApplyState(root, null, CHANGE).status, 'landing')
})

test('a resumed land refuses ambiguous archived directories', async () => {
  const { root, run, fake } = await prepareLegacyLanding()
  const archiveRoot = join(root, 'openspec', 'changes', 'archive')
  mkdirSync(join(archiveRoot, `2026-11-20-${CHANGE}`), { recursive: true })
  mkdirSync(join(archiveRoot, `2026-11-21-${CHANGE}`), { recursive: true })
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /multiple archived directories/,
  )
  assert.equal(readApplyState(root, null, CHANGE).status, 'landing')
})

test('the archive staging helper refuses an empty or foreign set', () => {
  const allowed = [
    'openspec/changes/archive/2026-01-01-widget',
    'openspec/specs',
    'openspec/changes/widget',
  ]
  assert.equal(archiveStagingProblem([], allowed), 'archive produced no staged changes')
  assert.equal(archiveStagingProblem(['openspec/changes/widget/proposal.md'], allowed), undefined)
  assert.match(archiveStagingProblem(['notes.txt'], allowed), /notes\.txt/)
})

test('archive directory names follow the dated change naming', () => {
  assert.equal(isArchiveDirectoryName('widget', '2026-01-01-widget'), true)
  assert.equal(isArchiveDirectoryName('widget', '2026-01-01-other'), false)
  assert.equal(isArchiveDirectoryName('2026-01-01-widget', '2026-01-01-widget'), true)
  assert.equal(isArchiveDirectoryName('2026-01-01-widget', '2026-01-02-widget'), false)
})

test('a resumed land with no archive directory runs the archive', async () => {
  const { root, run, fake } = await prepareLegacyLanding()
  rmSync(join(root, 'openspec', 'changes', 'archive'), { recursive: true, force: true })
  const landed = await call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  })
  assert.equal(readApplyState(root, null, CHANGE).status, 'archived')
  assert.equal(landed.archiveCommit, run(['rev-parse', 'HEAD']))
})

test('land refuses an archive path outside the main worktree', async () => {
  const { root, fake } = await readyLand()
  const original = fake.ctx.subprocess.spawn
  fake.ctx.subprocess.spawn = (spec) => {
    if (spec.argv.some((arg) => arg === 'archive')) {
      return {
        stdin: undefined,
        stdout: undefined,
        stderr: undefined,
        control: undefined,
        collected: {
          stdout: {
            readFrom: () => ({
              text: JSON.stringify({
                archive: { change: CHANGE, path: `/outside-${CHANGE}` },
                root: { path: join(root, 'openspec') },
              }),
            }),
          },
          stderr: { readFrom: () => ({ text: '' }) },
        },
        done: Promise.resolve({ exitCode: 0, signal: null }),
        terminate() {},
        waitForExit() {},
      }
    }
    return original(spec)
  }
  try {
    await assert.rejects(
      call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
      /outside the main worktree/,
    )
  } finally {
    fake.ctx.subprocess.spawn = original
  }
  assert.equal(readApplyState(root, null, CHANGE).status, 'landing')
})

test('a staged foreign path refuses the archive commit', async () => {
  const { root, fake } = await readyLand()
  mkdirSync(join(root, 'openspec', 'changes', 'other'), { recursive: true })
  writeFileSync(join(root, 'openspec', 'changes', 'other', 'notes.txt'), 'foreign\n')
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
  const directory = mkdtempSync(join(tmpdir(), 'dsh-land-staged-'))
  const wrapper = join(directory, 'git')
  writeFileSync(wrapper, [
    '#!/bin/sh',
    'if [ "$1" = "-C" ] && [ "$3" = "add" ] && [ "$4" = "-A" ] && [ "$5" = "--" ]; then',
    '  "$REAL_GIT" -C "$2" add openspec/changes/other/notes.txt',
    'fi',
    'exec "$REAL_GIT" "$@"',
    '',
  ].join('\n'), { mode: 0o755 })
  chmodSync(wrapper, 0o755)
  const savedPath = process.env.PATH
  const savedRealGit = process.env.REAL_GIT
  process.env.REAL_GIT = realGit
  process.env.PATH = `${directory}:${savedPath}`
  try {
    await assert.rejects(
      call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
      /index also carries/,
    )
  } finally {
    process.env.PATH = savedPath
    if (savedRealGit === undefined) delete process.env.REAL_GIT
    else process.env.REAL_GIT = savedRealGit
    rmSync(directory, { recursive: true, force: true })
  }
  assert.equal(readApplyState(root, null, CHANGE).status, 'landing')
})

test('a resumed archive commit with two archived directories refuses', async () => {
  const { root, run, fake } = await prepareLegacyLanding({ archive: true })
  const second = join(root, 'openspec', 'changes', 'archive', `2026-11-21-${CHANGE}`)
  mkdirSync(second, { recursive: true })
  writeFileSync(join(second, 'proposal.md'), '# second\n')
  run(['add', `openspec/changes/archive/2026-11-21-${CHANGE}`])
  run(['commit', '--amend', '--no-edit'])
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
    /does not add exactly one archived directory/,
  )
  assert.equal(readApplyState(root, null, CHANGE).status, 'landing')
})

test('an empty staged set refuses the archive commit', async () => {
  const { root, run, fake } = await readyLand()
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()
  const directory = mkdtempSync(join(tmpdir(), 'dsh-land-empty-'))
  const wrapper = join(directory, 'git')
  writeFileSync(wrapper, [
    '#!/bin/sh',
    'if [ "$1" = "-C" ] && [ "$3" = "rm" ] && [ "$4" = "-r" ] && [ "$5" = "--cached" ]; then',
    '  "$REAL_GIT" "$@"',
    '  "$REAL_GIT" -C "$2" reset -q',
    '  exit 0',
    'fi',
    'exec "$REAL_GIT" "$@"',
    '',
  ].join('\n'), { mode: 0o755 })
  chmodSync(wrapper, 0o755)
  const savedPath = process.env.PATH
  const savedRealGit = process.env.REAL_GIT
  process.env.REAL_GIT = realGit
  process.env.PATH = `${directory}:${savedPath}`
  try {
    await assert.rejects(
      call(fake, 'openspec_apply_worktree', { action: 'land', change: CHANGE, approvedBy: 'user' }),
      /archive produced no staged changes/,
    )
  } finally {
    process.env.PATH = savedPath
    if (savedRealGit === undefined) delete process.env.REAL_GIT
    else process.env.REAL_GIT = savedRealGit
    rmSync(directory, { recursive: true, force: true })
  }
  assert.equal(readApplyState(root, null, CHANGE).status, 'landing')
  assert.notEqual(run(['log', '-1', '--format=%s']), `chore(openspec): archive ${CHANGE}`)
})

test('land uses a ready pr beforeArchive record and names it in the manifest', async () => {
  const { root, run, fake } = await readyLand()
  const pr = promotePrGate(root)
  const landed = await call(fake, 'openspec_apply_worktree', {
    action: 'land', change: CHANGE, approvedBy: 'user',
  })
  assert.equal(landed.landCommit, run(['rev-parse', `${landed.archiveCommit}^1`]))
  const manifest = JSON.parse(readFileSync(join(root, landed.manifest), 'utf8'))
  assert.equal(manifest.beforeArchiveEntry, 'pr')
  assert.equal(manifest.applyReviewId, pr.id)
  assert.equal(
    manifest.reviewRecordHash,
    sha256(readFileSync(join(reviewDir(root), 'pr-review.json'), 'utf8')),
  )
})

test('a pr beforeArchive behind main writes no marker and names the pr review', async () => {
  const { root, run, fake } = await readyLand()
  promotePrGate(root)
  run(['commit', '--allow-empty', '-m', 'main moved'])
  await assert.rejects(
    () => call(fake, 'openspec_apply_worktree', {
      action: 'land', change: CHANGE, approvedBy: 'user',
    }),
    /rebase, retest and run openspec_review action=resume review=pr, then retry land/,
  )
  const pr = JSON.parse(readFileSync(join(reviewDir(root), 'pr-review.json'), 'utf8'))
  assert.equal(pr.rebaseReview, undefined)
})
