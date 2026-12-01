import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createFakeContext } from './fake-context.mjs'
import { startLockChild } from './fixtures/lock-child-runner.mjs'
import {
  applyWorktreeBranch,
  applyWorktreePath,
  createOrReuseApplyWorktree,
} from '../lib/worktree/create.js'
import { applyStatePath, readApplyState, writeApplyState } from '../lib/worktree/state.js'
import { gitCommonDir } from '../lib/review/store.js'
import { lockPath, inspectLock, recoverLock } from '../lib/worktree/lock.js'
import { PNPM_VERSION, buildRecord, pnpmBucket, writeRecord } from '../scripts/toolchain.mjs'
import { initFixtureRepo } from './git-fixture.mjs'

const roots = []

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
}

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'openspec-flow-worktree-create-'))
  roots.push(root)
  return root
}

function repository(change = 'demo') {
  const root = scratch()
  initFixtureRepo(root, ['-q'])
  git(root, ['config', 'user.email', 'test@example.com'])
  git(root, ['config', 'user.name', 'Test'])
  mkdirSync(join(root, 'openspec', 'changes', change), { recursive: true })
  writeFileSync(join(root, 'openspec', 'changes', change, 'tasks.md'), '# Tasks\n\n- [ ] 1.1 Do it\n')
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n')
  writeFileSync(join(root, 'package.json'), '{"engines":{"node":">=24.9.0"}}\n')
  writeFileSync(join(root, 'package-lock.json'), '{"lockfileVersion":3,"packages":{}}\n')
  writeFileSync(join(root, 'coverage.baseline.json'), '{"node":{"version":"v24.22.2"}}\n')
  writeFileSync(join(root, 'coverage.config.json'), '{"primaryNodeMajor":24}\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', 'seal'])
  return root
}

function context(cwd) {
  return createFakeContext({ cwd }).ctx
}

/**
 * A Host whose move really writes into the target, so a read-only worktree
 * fails the move with a filesystem error instead of a missing agent.
 *
 * The fake's `get` falls back to the context cwd, so it cannot tell a moved
 * session from an unmoved one; every attempted move is recorded instead.
 */
function readOnlyTargetContext(cwd) {
  const fake = createFakeContext({ cwd }).ctx
  const attempts = []
  fake.workingDirectory.set = async (_agent, path) => {
    attempts.push(path)
    chmodSync(path, 0o555)
    try {
      writeFileSync(join(path, '.host-session'), 'session\n')
    } finally {
      chmodSync(path, 0o755)
    }
  }
  return { fake, attempts }
}

/** Wait for a file the child process creates, so the overlap is deterministic. */
async function waitForFile(path, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${path}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

function deadChangeLock(root, token = 'dead-token') {
  const path = lockPath(gitCommonDir(root), 'change', { change: 'demo' })
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ schema: 1, token, pid: 2147483647, at: new Date().toISOString() })}\n`)
  return path
}

test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

test('creates a worktree from the seal commit, moves the session and writes the state', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  const agent = { id: 'create-test' }
  const state = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
  })
  assert.equal(state.worktree, applyWorktreePath(root, null, 'demo'))
  assert.equal(state.branch, applyWorktreeBranch(null, 'demo'))
  assert.equal(state.baseCommit, head)
  assert.equal(state.sealedCommit, head)
  assert.equal(state.lockPid, process.pid)
  assert.equal(existsSync(join(state.worktree, 'openspec', 'changes', 'demo', 'tasks.md')), true)
  assert.equal(fake.workingDirectory.get({ id: agent.id }), state.worktree)
  assert.deepEqual(readApplyState(root, null, 'demo'), state)
  assert.equal(git(root, ['status', '--porcelain']), '')
})

test('reuses an active worktree without creating a second checkout', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  const agent = { id: 'reuse-test' }
  const first = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
  })
  const second = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
  })
  assert.deepEqual(second, first)
  assert.equal(git(root, ['worktree', 'list', '--porcelain']).split('\n').filter((line) => line.startsWith('worktree ')).length, 2)
})

test('a detached worktree is refused instead of reused', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  const agent = { id: 'detached-test' }
  const first = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
  })
  git(first.worktree, ['checkout', '--detach'])
  await fake.workingDirectory.set({ id: agent.id }, root)
  await assert.rejects(
    createOrReuseApplyWorktree(fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
      signal: new AbortController().signal,
    }),
    /not on branch/,
  )
  assert.equal(fake.workingDirectory.get({ id: agent.id }), root)
  assert.deepEqual(readApplyState(root, null, 'demo'), first)
})

test('a worktree on another branch is refused instead of reused', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  const agent = { id: 'branch-switch-test' }
  const first = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
  })
  git(first.worktree, ['checkout', '-q', '-b', 'scratch-branch'])
  await fake.workingDirectory.set({ id: agent.id }, root)
  await assert.rejects(
    createOrReuseApplyWorktree(fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
      signal: new AbortController().signal,
    }),
    /not on branch/,
  )
  assert.equal(fake.workingDirectory.get({ id: agent.id }), root)
  assert.deepEqual(readApplyState(root, null, 'demo'), first)
})

test('a dirty worktree is refused instead of reused', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  const agent = { id: 'dirty-test' }
  const first = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
  })
  writeFileSync(join(first.worktree, 'scratch.txt'), 'work in progress\n')
  await fake.workingDirectory.set({ id: agent.id }, root)
  await assert.rejects(
    createOrReuseApplyWorktree(fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
      signal: new AbortController().signal,
    }),
    /uncommitted changes[\s\S]*scratch\.txt/u,
  )
  assert.equal(readFileSync(join(first.worktree, 'scratch.txt'), 'utf8'), 'work in progress\n')
  assert.equal(fake.workingDirectory.get({ id: agent.id }), root)
  assert.deepEqual(readApplyState(root, null, 'demo'), first)
})

test('a clean worktree with commits on its branch is still reused', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  const agent = { id: 'committed-reuse-test' }
  const first = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
  })
  writeFileSync(join(first.worktree, 'openspec', 'changes', 'demo', 'notes.md'), 'implementation\n')
  git(first.worktree, ['add', 'openspec'])
  git(first.worktree, ['commit', '-qm', 'implement'])
  const committed = git(first.worktree, ['rev-parse', 'HEAD'])
  assert.notEqual(committed, head)
  const second = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
  })
  assert.deepEqual(second, first)
  assert.equal(git(second.worktree, ['rev-parse', 'HEAD']), committed)
  assert.equal(fake.workingDirectory.get({ id: agent.id }), second.worktree)
})

test('uses a branch-safe name for a double-dot change and a leading-dot store', () => {
  const branch = applyWorktreeBranch('.store', 'release..1')
  assert.match(branch, /^openspec\/apply\/-store-release--1-[0-9a-f]{8}$/)
  assert.doesNotMatch(branch, /\.\./)
})

test('a non-git project refuses creation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'openspec-flow-worktree-create-'))
  roots.push(root)
  const fake = context(root)
  await assert.rejects(
    createOrReuseApplyWorktree(fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: 'a'.repeat(40),
      agent: { id: 'plain' }, signal: new AbortController().signal,
    }),
    /outside a git repository/,
  )
})

test('a failed creation removes the worktree, branch and state', async () => {
  const root = repository()
  const fake = context(root)
  const branch = applyWorktreeBranch(null, 'demo')
  await assert.rejects(
    createOrReuseApplyWorktree(fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: 'b'.repeat(40),
      agent: { id: 'failed' }, signal: new AbortController().signal,
    }),
    /git worktree add/,
  )
  assert.equal(existsSync(applyWorktreePath(root, null, 'demo')), false)
  assert.equal(readApplyState(root, null, 'demo'), undefined)
  assert.equal(existsSync(applyStatePath(root, null, 'demo')), false)
  assert.equal(git(root, ['branch', '--list', branch]), '')
})

test('an existing generated branch is replaced and an existing ignore line is reused', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const branch = applyWorktreeBranch(null, 'demo')
  git(root, ['branch', branch])
  const exclude = join(root, '.git', 'info', 'exclude')
  writeFileSync(exclude, '.cache/openspec-flow/worktrees/\n')
  const fake = context(root)
  const state = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head,
    agent: { id: 'branch-test' }, signal: new AbortController().signal,
  })
  assert.equal(state.branch, branch)
  assert.equal(git(root, ['status', '--porcelain']), '')
})

test('a missing exclude file is created', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  rmSync(join(root, '.git', 'info', 'exclude'), { force: true })
  const fake = context(root)
  await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head,
    agent: { id: 'exclude-test' }, signal: new AbortController().signal,
  })
  assert.match(readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8'), /worktrees/)
  assert.equal(git(root, ['status', '--porcelain']), '', 'the exclude keeps the checkout out of status')
})

test('a Host without a directory setter refuses before publishing state', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  await assert.rejects(
    createOrReuseApplyWorktree({ workingDirectory: {} }, {
      mainRoot: root, store: null, change: 'demo', sealCommit: head,
      agent: { id: 'no-set' }, signal: new AbortController().signal,
    }),
    /cannot move the session/,
  )
  assert.equal(readApplyState(root, null, 'demo'), undefined)
})

test('a missing agent is refused', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  await assert.rejects(
    createOrReuseApplyWorktree(fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: head,
      signal: new AbortController().signal,
    }),
    /requires an agent/,
  )
})


test('a landing state is refused by apply', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  const agent = { id: 'landing-test' }
  const state = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
  })
  writeApplyState(root, null, 'demo', { ...state, status: 'landing' })
  await assert.rejects(
    createOrReuseApplyWorktree(fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
      signal: new AbortController().signal,
    }),
    /landing/,
  )
})

test('apply refuses a dead owner lock and points to recover', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const path = deadChangeLock(root)
  const fake = context(root)
  await assert.rejects(
    createOrReuseApplyWorktree(fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: head,
      agent: { id: 'dead-owner' }, signal: new AbortController().signal,
    }),
    /held by dead process 2147483647 \(token dead-token\); recover it with openspec_apply_worktree action=recover scope=change expectedOwner=dead-token/,
  )
  assert.equal(inspectLock(path).state, 'dead')
  assert.equal(existsSync(applyWorktreePath(root, null, 'demo')), false)
  assert.equal(readApplyState(root, null, 'demo'), undefined)
  rmSync(path, { recursive: true, force: true })
})

test('apply succeeds after the dead owner lock is recovered', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  const agent = { id: 'after-recover' }
  const first = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
  })
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  // The incident leaves an active state whose recorded lockPid is dead and a
  // lock directory owned by that same dead process.
  writeApplyState(root, null, 'demo', { ...first, lockToken: 'dead-token', lockPid: 2147483647 })
  rmSync(path, { recursive: true, force: true })
  deadChangeLock(root)
  assert.deepEqual(
    recoverLock(common, 'change', { change: 'demo', expectedOwner: 'dead-token' }),
    { recovered: true, scope: 'change' },
  )
  const reused = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
  })
  assert.equal(reused.worktree, first.worktree)
  assert.equal(reused.sealedCommit, first.sealedCommit)
  assert.notEqual(reused.lockToken, 'dead-token')
  assert.notEqual(reused.lockToken, first.lockToken)
  assert.equal(reused.lockPid, process.pid)
  assert.deepEqual(readApplyState(root, null, 'demo'), reused)
  assert.equal(existsSync(first.worktree), true)
  assert.equal(fake.workingDirectory.get({ id: agent.id }), first.worktree)
  assert.equal(inspectLock(path).state, 'alive')
})

test('a dead owner lock also blocks reusing an active worktree', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  const agent = { id: 'reuse-dead' }
  const state = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
  })
  rmSync(lockPath(gitCommonDir(root), 'change', { change: 'demo' }), { recursive: true, force: true })
  deadChangeLock(root)
  await assert.rejects(
    createOrReuseApplyWorktree(fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
      signal: new AbortController().signal,
    }),
    /held by dead process 2147483647 .*action=recover scope=change expectedOwner=dead-token/,
  )
  assert.deepEqual(readApplyState(root, null, 'demo'), state)
})

test('a live change lock refuses before the dirt and branch checks', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  const agent = { id: 'busy-lock-test' }
  const options = {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
  }
  const state = await createOrReuseApplyWorktree(fake, options)
  writeFileSync(join(state.worktree, 'dirty.txt'), 'pending\n')
  const lock = lockPath(gitCommonDir(root), 'change', { store: null, change: 'demo' })
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' })
  try {
    mkdirSync(lock, { recursive: true })
    // A second process reads the active state, so the token it observes is the
    // recorded one while the pid belongs to the live holder.
    const recorded = readApplyState(root, null, 'demo')
    writeFileSync(join(lock, 'owner'), `${JSON.stringify({ pid: holder.pid, token: recorded.lockToken, what: 'apply:demo' })}\n`)
    await assert.rejects(createOrReuseApplyWorktree(fake, options), (error) => {
      assert.match(error.message, new RegExp(`held by another session \\(pid ${String(holder.pid)}, token ${String(recorded.lockToken)}\\)`))
      assert.doesNotMatch(error.message, /uncommitted changes/u, 'the dirty tree belongs to the live session')
      return true
    })
    assert.deepEqual(readApplyState(root, null, 'demo'), recorded, 'the refusal leaves the state untouched')
    assert.equal(readFileSync(join(lock, 'owner'), 'utf8').includes(String(holder.pid)), true, 'the live lock survives')
    assert.equal(existsSync(join(state.worktree, 'dirty.txt')), true, 'the holder worktree is untouched')
  } finally {
    holder.kill()
  }
})

test('a failed session move removes the new checkout', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  fake.workingDirectory.set = async () => {
    throw new Error('set failed')
  }
  await assert.rejects(
    createOrReuseApplyWorktree(fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: head,
      agent: { id: 'move-failed' }, signal: new AbortController().signal,
    }),
    /set failed/,
  )
  assert.equal(readApplyState(root, null, 'demo'), undefined)
  assert.equal(existsSync(applyWorktreePath(root, null, 'demo')), false)
  assert.equal(existsSync(lockPath(gitCommonDir(root), 'change', { change: 'demo' })), false)
})

test('a failed session move keeps a seal-created branch and its ref', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const branch = applyWorktreeBranch(null, 'demo')
  git(root, ['branch', branch, head])
  git(root, ['update-ref', 'refs/openspec-flow/seal/demo', head])
  const agent = { id: 'seal-branch-move' }
  const { fake, attempts } = readOnlyTargetContext(root)
  await assert.rejects(
    createOrReuseApplyWorktree(fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: head,
      agent, signal: new AbortController().signal,
    }),
    /EACCES|EPERM/,
  )
  assert.equal(git(root, ['rev-parse', `refs/heads/${branch}`]), head)
  assert.equal(git(root, ['rev-parse', 'refs/openspec-flow/seal/demo']), head)
  assert.equal(existsSync(applyWorktreePath(root, null, 'demo')), false)
  assert.equal(readApplyState(root, null, 'demo'), undefined)
  assert.equal(inspectLock(lockPath(gitCommonDir(root), 'change', { change: 'demo' })).state, 'missing')
  assert.deepEqual(attempts, [applyWorktreePath(root, null, 'demo')])
})

test('a failed session move deletes a branch the call created itself', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const branch = applyWorktreeBranch(null, 'demo')
  const agent = { id: 'own-branch-move' }
  const { fake, attempts } = readOnlyTargetContext(root)
  await assert.rejects(
    createOrReuseApplyWorktree(fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: head,
      agent, signal: new AbortController().signal,
    }),
    /EACCES|EPERM/,
  )
  assert.equal(git(root, ['branch', '--list', branch]), '')
  assert.equal(existsSync(applyWorktreePath(root, null, 'demo')), false)
  assert.equal(readApplyState(root, null, 'demo'), undefined)
  assert.equal(inspectLock(lockPath(gitCommonDir(root), 'change', { change: 'demo' })).state, 'missing')
  assert.deepEqual(attempts, [applyWorktreePath(root, null, 'demo')])
})

test('a retry after a failed creation reuses the same branch commit', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const branch = applyWorktreeBranch(null, 'demo')
  const failed = readOnlyTargetContext(root)
  await assert.rejects(
    createOrReuseApplyWorktree(failed.fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: head,
      agent: { id: 'retry-failed' }, signal: new AbortController().signal,
    }),
    /EACCES|EPERM/,
  )
  assert.deepEqual(failed.attempts, [applyWorktreePath(root, null, 'demo')])
  assert.equal(existsSync(applyWorktreePath(root, null, 'demo')), false)
  assert.equal(readApplyState(root, null, 'demo'), undefined)
  assert.equal(inspectLock(lockPath(gitCommonDir(root), 'change', { change: 'demo' })).state, 'missing')
  const state = await createOrReuseApplyWorktree(context(root), {
    mainRoot: root, store: null, change: 'demo', sealCommit: head,
    agent: { id: 'retry' }, signal: new AbortController().signal,
  })
  assert.equal(state.baseCommit, head)
  assert.equal(git(root, ['rev-parse', `refs/heads/${branch}`]), head)
})


test('creation runs the injected preparation before publishing the state', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  const calls = []
  const state = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent: { id: 'prepare-test' },
    signal: new AbortController().signal,
    prepareEnvironment: async ({ worktree }) => { calls.push(worktree) },
  })
  assert.deepEqual(calls, [state.worktree])
  assert.equal(readApplyState(root, null, 'demo').status, 'active')
})

test('a failed preparation rolls the worktree and state back', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  await assert.rejects(
    createOrReuseApplyWorktree(fake, {
      mainRoot: root, store: null, change: 'demo', sealCommit: head, agent: { id: 'prepare-fail' },
      signal: new AbortController().signal,
      prepareEnvironment: async () => { throw new Error('preparation failed') },
    }),
    /preparation failed/,
  )
  assert.equal(existsSync(applyWorktreePath(root, null, 'demo')), false)
  assert.equal(readApplyState(root, null, 'demo'), undefined)
})

test('reuse skips a current record and prepares a stale one', async () => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const fake = context(root)
  const agent = { id: 'reuse-record' }
  const calls = []
  const first = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
    prepareEnvironment: async () => { calls.push('first') },
  })
  // The toolchain cache is dirt unless the repository ignores it, so this case
  // ignores it explicitly instead of relying on the shared fixture.
  const excludeFile = join(root, '.git', 'info', 'exclude')
  writeFileSync(excludeFile, `${readFileSync(excludeFile, 'utf8')}.cache/\n`)
  const toolchainDir = join(first.worktree, '.cache', 'toolchain')
  mkdirSync(toolchainDir, { recursive: true })
  const node = join(toolchainDir, 'node')
  const pnpmJs = join(toolchainDir, 'pnpm.mjs')
  const binDir = join(toolchainDir, 'bin')
  writeFileSync(node, '')
  writeFileSync(pnpmJs, '')
  mkdirSync(binDir, { recursive: true })
  writeRecord(first.worktree, buildRecord({
    root: first.worktree,
    requirements: { nodeRange: '>=24.9.0', primaryNodeMajor: 24, pnpm: PNPM_VERSION },
    node: { path: node, version: 'v24.22.2', source: 'host' },
    npm: { path: node, version: '11.0.0' },
    pnpm: { bucket: pnpmBucket('/shared'), version: PNPM_VERSION, js: pnpmJs, binDir, node },
    chromium: null,
  }))
  const second = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
    prepareEnvironment: async () => { calls.push('second') },
  })
  assert.deepEqual(calls, ['first'])
  writeFileSync(join(second.worktree, 'package-lock.json'), '{"lockfileVersion":3,"packages":{"x":{}}}\n')
  git(second.worktree, ['commit', '-aqm', 'move the pin'])
  await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head, agent,
    signal: new AbortController().signal,
    prepareEnvironment: async () => { calls.push('stale') },
  })
  assert.deepEqual(calls, ['first', 'stale'])
})

test('a child process reacquires a dead owner lock and replaces the state token and pid', async (t) => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const first = await createOrReuseApplyWorktree(context(root), {
    mainRoot: root, store: null, change: 'demo', sealCommit: head,
    agent: { id: 'dead-owner' }, signal: new AbortController().signal,
  })
  const common = gitCommonDir(root)
  writeApplyState(root, null, 'demo', { ...first, lockToken: 'dead-token', lockPid: 2147483647 })
  rmSync(lockPath(common, 'change', { change: 'demo' }), { recursive: true, force: true })
  const child = startLockChild('create-worktree', { mainRoot: root, change: 'demo', sealCommit: head })
  t.after(() => child.child.kill('SIGKILL'))
  const ready = await child.ready
  assert.notEqual(ready.pid, process.pid)
  await child.done
  const state = readApplyState(root, null, 'demo')
  assert.equal(state.lockPid, ready.pid)
  assert.notEqual(state.lockToken, 'dead-token')
  assert.equal(state.worktree, first.worktree)
})

test('creating one worktree does not block another change', async (t) => {
  const root = repository()
  const head = git(root, ['rev-parse', 'HEAD'])
  const signal = new AbortController().signal
  const fake = context(root)
  const existing = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head,
    agent: { id: 'parent' }, signal,
  })
  const holdFile = join(scratch(), 'holding')
  const releaseFile = join(scratch(), 'release')
  const child = startLockChild('create-worktree', {
    mainRoot: root, change: 'one', sealCommit: head, holdFile, releaseFile,
  })
  t.after(() => child.child.kill('SIGKILL'))
  const ready = await child.ready
  await waitForFile(holdFile)
  const common = gitCommonDir(root)
  assert.equal(existsSync(lockPath(common, 'change', { change: 'one' })), true, 'the child holds the change lock')
  assert.equal(existsSync(lockPath(common, 'lifecycle')), false, 'creating a worktree takes no lifecycle lock')

  const again = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'demo', sealCommit: head,
    agent: { id: 'parent' }, signal,
  })
  assert.equal(again.worktree, existing.worktree)
  const parallel = await createOrReuseApplyWorktree(fake, {
    mainRoot: root, store: null, change: 'two', sealCommit: head,
    agent: { id: 'parent-two' }, signal,
  })
  assert.equal(existsSync(parallel.worktree), true)
  assert.equal(inspectLock(lockPath(common, 'change', { change: 'demo' })).state, 'alive')

  writeFileSync(releaseFile, 'release\n')
  await child.done
  const childState = readApplyState(root, null, 'one')
  assert.equal(childState.worktree, applyWorktreePath(root, null, 'one'))
  assert.equal(childState.lockPid, ready.pid)
  assert.equal(existsSync(childState.worktree), true)
})
