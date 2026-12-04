import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../index.js'
import { gitCommonDir } from '../lib/review/store.js'
import { applyStatePath, writeApplyState } from '../lib/worktree/state.js'
import { lockPath } from '../lib/worktree/lock.js'
import { createFakeContext } from './fake-context.mjs'
import { initFixtureRepo } from './git-fixture.mjs'

const roots = []

function temporary() {
  const root = mkdtempSync(join(tmpdir(), 'openspec-flow-worktree-inspect-'))
  roots.push(root)
  return root
}

function repository() {
  const root = temporary()
  initFixtureRepo(root, ['-q'])
  execFileSync('git', ['-C', root, 'config', 'user.email', 'test@example.com'])
  execFileSync('git', ['-C', root, 'config', 'user.name', 'Test'])
  writeFileSync(join(root, 'README.md'), 'root\n')
  execFileSync('git', ['-C', root, 'add', 'README.md'])
  execFileSync('git', ['-C', root, 'commit', '-qm', 'root'])
  return root
}

function setup(root) {
  const fake = createFakeContext({ cwd: root })
  apply(fake.ctx, { timeoutMs: 30_000, reviews: { draft: { enabled: false }, apply: { enabled: false } } })
  return fake
}

async function call(fake, name, args) {
  const tool = fake.tools.get(name)
  assert.ok(tool, `tool ${name} is registered`)
  return tool.execute(args, { agent: { id: 'worktree-test' }, signal: new AbortController().signal })
}

function state(root, extra = {}) {
  return {
    schemaVersion: 1,
    change: 'demo',
    store: null,
    mainRoot: root,
    worktree: join(root, 'worktree'),
    branch: 'openspec/apply/demo',
    baseCommit: 'a'.repeat(40),
    sealedCommit: null,
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    lastUsedAt: '2026-01-01T00:00:00.000Z',
    lockToken: 'token',
    lockPid: 123,
    ...extra,
  }
}

test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

test('worktree inspection is read-only and reports ready state', async () => {
  const root = repository()
  mkdirSync(join(root, 'worktree'))
  writeApplyState(root, null, 'demo', state(root))
  const before = readFileSync(applyStatePath(root, null, 'demo'), 'utf8')
  const fake = setup(root)
  const result = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(result.status, 'ready')
  assert.equal(result.state.valid, true)
  assert.equal(result.worktree.exists, true)
  assert.deepEqual(result.locks.map((entry) => entry.held), [false, false])
  const branch = fake.tools.get('openspec_inspect').output.schema.oneOf.find((entry) => entry.properties?.repair !== undefined)
  assert.ok(branch, 'the worktree output branch exists')
  for (const lock of result.locks) {
    for (const key of Object.keys(lock)) assert.ok(key in branch.properties.locks.items.properties, `lock field ${key} is declared`)
  }
  assert.equal(result.repair.action, 'none')
  assert.equal('cache' in result, false)
  assert.equal('profile' in result, false)
  assert.equal('port' in result, false)
  assert.equal('root' in result, false, 'no OpenSpec root means no path base')
  assert.equal(existsSync(result.state.path), true, 'the state path stays absolute without a root')
  assert.equal(readFileSync(applyStatePath(root, null, 'demo'), 'utf8'), before)
})

test('a failing root resolution keeps the inspection ready and absolute', async () => {
  const root = repository()
  mkdirSync(join(root, 'openspec', 'changes'), { recursive: true })
  mkdirSync(join(root, 'worktree'))
  writeApplyState(root, null, 'demo', state(root))
  const fake = setup(root)
  // An aborted CLI call stands in for an unhealthy one: the resolver sees the
  // failure, the inspection must still report the state it can read.
  const result = await fake.tools.get('openspec_inspect').execute(
    { action: 'worktree', change: 'demo' },
    { agent: { id: 'worktree-test' }, signal: AbortSignal.abort(new Error('OpenSpec CLI is unavailable')) },
  )
  assert.equal(result.status, 'ready', 'the diagnosis still runs when the CLI fails')
  assert.equal(result.state.valid, true)
  assert.equal('root' in result, false, 'a failed resolution reports no path base')
  assert.equal(existsSync(result.state.path), true, 'the state path stays absolute')
  assert.equal(result.repair.action, 'none')
  assert.match(result.repair.message, /did not resolve a project root: OpenSpec CLI is unavailable/)
})

test('inspection resolves the root above the session directory', async () => {
  const root = repository()
  mkdirSync(join(root, 'openspec', 'changes'), { recursive: true })
  mkdirSync(join(root, 'worktree'))
  writeApplyState(root, null, 'demo', state(root))
  const session = join(root, 'src')
  mkdirSync(session)
  const fake = setup(session)
  const result = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(result.root.path, root, 'the root is resolved, not the session directory')
  assert.equal(result.root.source, 'nearest')
  assert.equal(result.state.worktree, 'worktree')
  assert.equal(result.worktree.path, 'worktree')
  assert.equal(existsSync(join(root, result.state.path)), true, 'the state path is relative to the root')
  for (const lock of result.locks) assert.equal(lock.path.startsWith('/'), false, 'lock paths are relative to the root')
})

test('a missing worktree is a manual repair and writes nothing', async () => {
  const root = repository()
  writeApplyState(root, null, 'demo', state(root))
  const fake = setup(root)
  const result = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(result.status, 'repair-required')
  assert.equal(result.repair.action, 'manual')
  assert.match(result.repair.message, /does not exist/)
  assert.equal(existsSync(join(root, 'worktree')), false)
})

test('a corrupt state is reported and not rewritten', async () => {
  const root = repository()
  const path = applyStatePath(root, null, 'demo')
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, '{not json')
  const fake = setup(root)
  const result = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(result.status, 'repair-required')
  assert.equal(result.state.valid, false)
  assert.equal(result.repair.action, 'manual')
  assert.equal(readFileSync(path, 'utf8'), '{not json')
})

test('a dead lock is reported as a recover repair', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  mkdirSync(lockPath(common, 'change', { change: 'demo' }), { recursive: true })
  writeFileSync(join(lockPath(common, 'change', { change: 'demo' }), 'owner'), `${JSON.stringify({
    schema: 1, token: 'dead-token', pid: 2147483647, at: new Date().toISOString(), what: 'test',
  })}\n`)
  const fake = setup(root)
  const result = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(result.status, 'repair-required')
  assert.deepEqual(result.repair, { action: 'recover', scope: 'change', expectedOwner: 'dead-token' })
})

test('recover removes the dead lock after the token matches', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'owner'), `${JSON.stringify({
    schema: 1, token: 'dead-token', pid: 2147483647, at: new Date().toISOString(), what: 'test',
  })}\n`)
  const fake = setup(root)
  const result = await call(fake, 'openspec_apply_worktree', {
    action: 'recover', change: 'demo', scope: 'change', expectedOwner: 'dead-token',
  })
  assert.deepEqual(result, { recovered: true, scope: 'change' })
  assert.equal(existsSync(path), false)
})

test('recover reclaims a stale recovery mutex and removes the dead lock', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  const recovery = `${path}.recover.d`
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'owner'), `${JSON.stringify({
    schema: 1, token: 'dead-token', pid: 2147483647, at: new Date().toISOString(), what: 'test',
  })}\n`)
  mkdirSync(recovery)
  writeFileSync(join(recovery, 'owner'), `${JSON.stringify({
    schema: 1, token: 'stale', pid: 2147483647, at: new Date().toISOString(),
  })}\n`)
  const fake = setup(root)
  const result = await call(fake, 'openspec_apply_worktree', {
    action: 'recover', change: 'demo', scope: 'change', expectedOwner: 'dead-token',
  })
  assert.deepEqual(result, { recovered: true, scope: 'change' })
  assert.equal(existsSync(path), false)
  assert.equal(existsSync(recovery), false)
})

test('a leftover recovery mutex is reported and left in place', async () => {
  const root = repository()
  mkdirSync(join(root, 'openspec', 'changes'), { recursive: true })
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  const recovery = `${path}.recover.d`
  mkdirSync(recovery, { recursive: true })
  writeFileSync(join(recovery, 'owner'), `${JSON.stringify({
    schema: 1, token: 'stale', pid: 2147483647, at: new Date().toISOString(),
  })}\n`)
  const fake = setup(root)
  const dead = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(dead.status, 'repair-required')
  assert.equal(dead.repair.action, 'manual')
  assert.match(dead.repair.message, /change recovery mutex .*dead process 2147483647/)
  const entry = dead.locks.find((lock) => lock.scope === 'change')
  assert.equal(entry.recovery.state, 'dead')
  assert.equal(entry.recovery.owner.token, 'stale')
  assert.equal(entry.path.startsWith('/'), false, `locks[].path is absolute: ${entry.path}`)
  assert.equal(
    entry.recovery.path,
    `${entry.path}.recover.d`,
    'the recovery mutex path is not projected with its lock path',
  )
  assert.ok(
    dead.repair.message.includes(`mutex at ${entry.recovery.path} `),
    `the repair message carries an unprojected path: ${dead.repair.message}`,
  )
  assert.equal(existsSync(recovery), true)

  writeFileSync(join(recovery, 'owner'), 'not json')
  const corrupt = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(corrupt.repair.action, 'manual')
  assert.match(corrupt.repair.message, /no usable owner/)
  assert.equal(corrupt.locks.find((lock) => lock.scope === 'change').recovery.state, 'corrupt')

  writeFileSync(join(recovery, 'owner'), '{}\n')
  const ownerless = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(ownerless.repair.action, 'manual')
  assert.match(ownerless.repair.message, /no usable owner/)
  assert.doesNotMatch(ownerless.repair.message, /undefined/)
  assert.equal(ownerless.locks.find((lock) => lock.scope === 'change').recovery.state, 'corrupt')

  writeFileSync(join(recovery, 'owner'), `${JSON.stringify({ schema: 1, token: 'busy', pid: process.pid })}\n`)
  const live = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(live.repair.action, 'none')
  assert.equal(live.locks.find((lock) => lock.scope === 'change').recovery.state, 'alive')
})

test('recover rejects missing owner and scope arguments before touching a lock', async () => {
  const root = repository()
  const fake = setup(root)
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'recover', change: 'demo', scope: 'change' }),
    /requires the expectedOwner token/,
  )
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'recover', expectedOwner: 'x', scope: 'bogus' }),
    /unknown lock scope/,
  )
})

test('a non-git project reports worktree state unavailable', async () => {
  const root = temporary()
  const fake = setup(root)
  const result = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(result.status, 'unavailable')
  assert.equal(result.state.path, undefined)
  assert.deepEqual(result.locks, [])
  assert.equal(result.repair.action, 'manual')
})

test('recover rejects an unknown action and a non-git project', async () => {
  const root = temporary()
  const fake = setup(root)
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', { action: 'bogus' }),
    /Unsupported action 'bogus'/,
  )
  await assert.rejects(
    call(fake, 'openspec_apply_worktree', {
      action: 'recover', scope: 'lifecycle', expectedOwner: 'x',
    }),
    /unavailable outside a git repository/,
  )
})


test('an absent state is unavailable and writes nothing', async () => {
  const root = repository()
  const fake = setup(root)
  const result = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(result.status, 'unavailable')
  assert.equal(result.state.exists, false)
  assert.equal(result.repair.action, 'none')
  assert.equal(existsSync(applyStatePath(root, null, 'demo')), false)
})

test('a lock directory without an owner is a manual repair', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  mkdirSync(lockPath(common, 'change', { change: 'demo' }), { recursive: true })
  const fake = setup(root)
  const result = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(result.status, 'repair-required')
  assert.equal(result.repair.action, 'manual')
  assert.match(result.repair.message, /no usable owner/)
  assert.equal(result.locks[1].held, true)
  assert.equal(result.locks[1].state, 'corrupt')
})

test('an archived state names cleanup until both flags are complete', async () => {
  const root = repository()
  const fake = setup(root)
  const worktree = join(root, '.cache', 'openspec-flow', 'worktrees', 'local#demo')
  mkdirSync(worktree, { recursive: true })
  writeApplyState(root, null, 'demo', state(root, {
    worktree, status: 'archived', lockToken: null, lockPid: null,
  }))
  const pending = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(pending.repair.action, 'cleanup')
  writeApplyState(root, null, 'demo', state(root, {
    worktree,
    status: 'archived',
    lockToken: null,
    lockPid: null,
    cleanup: { worktreeRemoved: true, branchRemoved: true, at: '2026-01-02T00:00:00.000Z' },
  }))
  const cleaned = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(cleaned.status, 'ready')
  assert.equal(cleaned.repair.action, 'none')
})

test('an archived state with a hand-deleted checkout is a manual repair', async () => {
  const root = repository()
  const fake = setup(root)
  writeApplyState(root, null, 'demo', state(root, {
    worktree: join(root, '.cache', 'openspec-flow', 'worktrees', 'local#deleted'),
    status: 'archived',
    lockToken: null,
    lockPid: null,
  }))
  const view = await call(fake, 'openspec_inspect', { action: 'worktree', change: 'demo' })
  assert.equal(view.repair.action, 'manual')
  assert.match(view.repair.message, /does not exist/)
})
