import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'

import { gitCommonDir } from '../lib/review/store.js'
import {
  acquireLock, acquireOrdered, inspectLock, inspectRecovery, isDeadLock, lockPath, publishRecovery,
  reclaimRecovery, recoverLock, releaseLock,
} from '../lib/worktree/lock.js'
import { startLockChild } from './fixtures/lock-child-runner.mjs'
import { initFixtureRepo } from './git-fixture.mjs'

const roots = []

function temporary() {
  const root = mkdtempSync(join(tmpdir(), 'openspec-flow-worktree-lock-'))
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

test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const lockModule = new URL('../lib/worktree/lock.js', import.meta.url).href

/** Recover in a child process, held back by a barrier file until the parent writes it. */
function recoverChild({ common, change, expectedOwner, barrier }) {
  const code = `
import { existsSync } from 'node:fs'
import { recoverLock } from ${JSON.stringify(lockModule)}
const { LOCK_COMMON, LOCK_CHANGE, LOCK_OWNER, LOCK_BARRIER } = process.env
while (!existsSync(LOCK_BARRIER)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2)
try {
  const result = recoverLock(LOCK_COMMON, 'change', { change: LOCK_CHANGE, expectedOwner: LOCK_OWNER })
  process.stdout.write(JSON.stringify({ ok: true, result }))
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, message: error.message }))
}
`
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
      env: { ...process.env, LOCK_COMMON: common, LOCK_CHANGE: change, LOCK_OWNER: expectedOwner, LOCK_BARRIER: barrier },
    })
    let out = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { out += chunk })
    child.on('close', (status) => resolve({ status, out }))
  })
}

test('the lifecycle lock is exclusive and releases', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const first = await acquireLock(common, 'lifecycle', { what: 'first', timeoutMs: 1000 })
  await assert.rejects(
    acquireLock(common, 'lifecycle', { what: 'second', timeoutMs: 60 }),
    /another operation holds the lifecycle lock .*pid \d+, token .*expectedOwner=.*/,
  )
  assert.equal(inspectLock(lockPath(common, 'lifecycle')).state, 'alive')
  assert.deepEqual(releaseLock(first), { released: true })
  assert.equal(inspectLock(lockPath(common, 'lifecycle')).state, 'missing')
})

test('different change locks are independent', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const first = await acquireLock(common, 'change', { change: 'one', timeoutMs: 1000 })
  const second = await acquireLock(common, 'change', { change: 'two', timeoutMs: 1000 })
  assert.equal(inspectLock(lockPath(common, 'change', { change: 'one' })).state, 'alive')
  assert.equal(inspectLock(lockPath(common, 'change', { change: 'two' })).state, 'alive')
  releaseLock(first)
  releaseLock(second)
})

test('the same change lock is serialized', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const first = await acquireLock(common, 'change', { change: 'demo', timeoutMs: 1000 })
  await assert.rejects(
    acquireLock(common, 'change', { change: 'demo', timeoutMs: 60 }),
    /another operation holds the change lock/,
  )
  releaseLock(first)
})

test('the lifecycle lock cannot be acquired after a change lock', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const change = await acquireLock(common, 'change', { change: 'demo', timeoutMs: 1000 })
  await assert.rejects(
    acquireLock(common, 'lifecycle', { timeoutMs: 1000 }),
    /lifecycle lock must be acquired before a change lock/,
  )
  assert.equal(inspectLock(lockPath(common, 'lifecycle')).state, 'missing')
  releaseLock(change)
})

test('a lifecycle request is refused only for the change lock it names', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const other = await acquireLock(common, 'change', { change: 'other', timeoutMs: 1000 })
  const lifecycle = await acquireLock(common, 'lifecycle', { change: 'mine', timeoutMs: 1000 })
  assert.equal(inspectLock(lockPath(common, 'lifecycle')).state, 'alive')
  releaseLock(lifecycle)
  await assert.rejects(
    acquireLock(common, 'lifecycle', { change: 'other', timeoutMs: 1000 }),
    /lifecycle lock must be acquired before a change lock/,
  )
  assert.equal(inspectLock(lockPath(common, 'lifecycle')).state, 'missing')
  releaseLock(other)
})

test('a lifecycle request without a change is refused while a change lock is held', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const held = await acquireLock(common, 'change', { change: 'mine', timeoutMs: 1000 })
  await assert.rejects(
    acquireLock(common, 'lifecycle', { timeoutMs: 1000 }),
    /lifecycle lock must be acquired before a change lock/,
  )
  await assert.rejects(
    acquireLock(common, 'lifecycle', { store: 'team', timeoutMs: 1000 }),
    /lifecycle lock must be acquired before a change lock/,
  )
  assert.equal(inspectLock(lockPath(common, 'lifecycle')).state, 'missing')
  releaseLock(held)
})

test("another repository's change lock does not refuse an unnamed lifecycle request", async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const otherCommon = gitCommonDir(repository())
  const other = await acquireLock(otherCommon, 'change', { change: 'mine', timeoutMs: 1000 })
  const lifecycle = await acquireLock(common, 'lifecycle', { timeoutMs: 1000 })
  releaseLock(lifecycle)
  releaseLock(other)
})

test('releasing one change lock keeps the other change lock registered', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const first = await acquireLock(common, 'change', { change: 'one', timeoutMs: 1000 })
  const second = await acquireLock(common, 'change', { change: 'two', timeoutMs: 1000 })
  assert.deepEqual(releaseLock(first), { released: true })
  await assert.rejects(
    acquireLock(common, 'lifecycle', { change: 'two', timeoutMs: 1000 }),
    /lifecycle lock must be acquired before a change lock/,
  )
  const lifecycle = await acquireLock(common, 'lifecycle', { change: 'one', timeoutMs: 1000 })
  releaseLock(lifecycle)
  releaseLock(second)
})

test('ordered acquisition takes lifecycle then change', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const handles = await acquireOrdered(common, { change: 'demo', timeoutMs: 1000 })
  assert.equal(inspectLock(lockPath(common, 'lifecycle')).state, 'alive')
  assert.equal(inspectLock(lockPath(common, 'change', { change: 'demo' })).state, 'alive')
  releaseLock(handles.change)
  releaseLock(handles.lifecycle)
})

test('release leaves a lock whose owner changed', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const handle = await acquireLock(common, 'change', { change: 'demo', timeoutMs: 1000 })
  const path = lockPath(common, 'change', { change: 'demo' })
  const owner = JSON.parse(readFileSync(join(path, 'owner'), 'utf8'))
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ ...owner, token: 'other' })}\n`)
  const result = releaseLock(handle)
  assert.equal(result.released, false)
  assert.equal(result.owner.token, 'other')
  assert.equal(existsSync(path), true)
  rmSync(path, { recursive: true, force: true })
})

test('a dead owner is recovered by token and a live owner is refused', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const handle = await acquireLock(common, 'change', { change: 'demo', timeoutMs: 1000 })
  const path = lockPath(common, 'change', { change: 'demo' })
  await assert.rejects(
    Promise.resolve().then(() => recoverLock(common, 'change', { change: 'demo', expectedOwner: handle.owner.token })),
    /held by live process/,
  )
  const owner = JSON.parse(readFileSync(join(path, 'owner'), 'utf8'))
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ ...owner, pid: 2147483647 })}\n`)
  assert.equal(isDeadLock({ held: true, alive: false }), true)
  const recovered = recoverLock(common, 'change', { change: 'demo', expectedOwner: owner.token })
  assert.deepEqual(recovered, { recovered: true, scope: 'change' })
  assert.equal(existsSync(path), false)
})

test('recovery refuses a changed token and a missing owner', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const handle = await acquireLock(common, 'change', { change: 'demo', timeoutMs: 1000 })
  const path = lockPath(common, 'change', { change: 'demo' })
  const owner = JSON.parse(readFileSync(join(path, 'owner'), 'utf8'))
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ ...owner, pid: 2147483647 })}\n`)
  assert.throws(
    () => recoverLock(common, 'change', { change: 'demo', expectedOwner: 'wrong' }),
    /changed owner/,
  )
  rmSync(path, { recursive: true, force: true })
  assert.throws(
    () => recoverLock(common, 'change', { change: 'demo', expectedOwner: handle.owner.token }),
    /is missing/,
  )
})

test('recovery requires a scope and an owner token', () => {
  const root = repository()
  const common = gitCommonDir(root)
  assert.throws(() => recoverLock(common, 'bogus', { expectedOwner: 'x' }), /unknown lock scope/)
  assert.throws(() => recoverLock(common, 'change', { change: 'demo' }), /requires the expectedOwner token/)
  assert.throws(() => recoverLock(common, 'change', { expectedOwner: 'x' }), /requires a non-empty change/)
})

test('a dead recovery mutex is reclaimed and removed with the lock', () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  const recovery = `${path}.recover.d`
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ schema: 1, token: 'dead', pid: 2147483647 })}\n`)
  mkdirSync(recovery)
  writeFileSync(join(recovery, 'owner'), `${JSON.stringify({
    schema: 1, token: 'stale', pid: 2147483647, at: new Date().toISOString(),
  })}\n`)
  const stale = JSON.parse(readFileSync(join(recovery, 'owner'), 'utf8'))
  assert.deepEqual(inspectRecovery(path), { path: recovery, state: 'dead', owner: stale })
  assert.deepEqual(recoverLock(common, 'change', { change: 'demo', expectedOwner: 'dead' }), {
    recovered: true,
    scope: 'change',
  })
  assert.equal(existsSync(path), false)
  assert.equal(existsSync(recovery), false)
  assert.equal(inspectRecovery(path).state, 'missing')
})

test('a live recovery mutex still refuses recovery and is left in place', () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  const recovery = `${path}.recover.d`
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ schema: 1, token: 'dead', pid: 2147483647 })}\n`)
  mkdirSync(recovery)
  writeFileSync(join(recovery, 'owner'), `${JSON.stringify({ schema: 1, token: 'busy', pid: process.pid })}\n`)
  assert.throws(
    () => recoverLock(common, 'change', { change: 'demo', expectedOwner: 'dead' }),
    /another recovery holds .*pid \d+, token busy/,
  )
  assert.equal(inspectRecovery(path).state, 'alive')
  assert.equal(existsSync(recovery), true)
  assert.equal(existsSync(path), true)
})

test('a reclaim refuses a dead mutex whose token or pid moved after the observation', () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  const recovery = `${path}.recover.d`
  mkdirSync(recovery, { recursive: true })
  writeFileSync(join(recovery, 'owner'), `${JSON.stringify({ schema: 1, token: 'fresh', pid: 2147483647 })}\n`)
  assert.equal(reclaimRecovery(recovery, { token: 'stale', pid: 2147483647 }), false)
  assert.equal(inspectLock(recovery).owner.token, 'fresh')
  assert.equal(reclaimRecovery(recovery, { token: 'fresh', pid: process.pid }), false)
  assert.equal(inspectLock(recovery).owner.pid, 2147483647)
  assert.equal(inspectLock(recovery).state, 'dead')
})

test('recovery publishes the mutex with its owner and ignores a staging leftover', () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  const recovery = `${path}.recover.d`
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ schema: 1, token: 'dead', pid: 2147483647 })}\n`)
  // A recovery killed before its rename leaves only this staging directory.
  const staged = `${recovery}.pending-1-1-1`
  mkdirSync(staged)
  try {
    assert.deepEqual(recoverLock(common, 'change', { change: 'demo', expectedOwner: 'dead' }), {
      recovered: true,
      scope: 'change',
    })
    assert.equal(existsSync(recovery), false)
    const leftovers = readdirSync(dirname(path)).filter((name) => name.includes('.pending-') && name !== basename(staged))
    assert.deepEqual(leftovers, [])
  } finally {
    rmSync(staged, { recursive: true, force: true })
  }
})

test('a recovery mutex with a parsed owner but no token is refused as unusable', () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  const recovery = `${path}.recover.d`
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ schema: 1, token: 'dead', pid: 2147483647 })}\n`)
  mkdirSync(recovery)
  writeFileSync(join(recovery, 'owner'), '{}\n')
  assert.throws(
    () => recoverLock(common, 'change', { change: 'demo', expectedOwner: 'dead' }),
    /without a usable owner \(the owner file has no integer pid or token\)/,
  )
  assert.equal(existsSync(recovery), true)
  assert.equal(existsSync(path), true)
})

test('a publish reports a mutex another recovery already took', () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  const recovery = `${path}.recover.d`
  mkdirSync(recovery, { recursive: true })
  writeFileSync(join(recovery, 'owner'), `${JSON.stringify({ schema: 1, token: 'other', pid: process.pid })}\n`)
  assert.throws(() => publishRecovery(recovery, 'mine'), /another recovery holds .*pid \d+, token other/)
  assert.equal(inspectRecovery(path).state, 'alive')
  const leftovers = readdirSync(dirname(path)).filter((name) => name.includes('.pending-'))
  assert.deepEqual(leftovers, [])
})

test('recovery surfaces a mutex creation failure', () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  const directory = dirname(path)
  mkdirSync(directory, { recursive: true })
  chmodSync(directory, 0o555)
  try {
    assert.throws(
      () => recoverLock(common, 'change', { change: 'demo', expectedOwner: 'x' }),
      /EACCES|EPERM|EROFS/,
    )
  } finally {
    chmodSync(directory, 0o755)
  }
  assert.equal(existsSync(`${path}.recover.d`), false)
})

test('a reclaim puts back a mutex whose owner changed after the observation', () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  const recovery = `${path}.recover.d`
  mkdirSync(recovery, { recursive: true })
  writeFileSync(join(recovery, 'owner'), `${JSON.stringify({ schema: 1, token: 'live', pid: process.pid })}\n`)
  assert.equal(reclaimRecovery(recovery, { token: 'stale', pid: 2147483647 }), false)
  assert.equal(inspectLock(recovery).owner.token, 'live')
  assert.equal(reclaimRecovery(`${path}.missing.recover.d`, { token: 'stale', pid: 2147483647 }), false)
})

test('inspection reports corrupt and missing owners', () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  assert.equal(inspectLock(path).state, 'missing')
  mkdirSync(join(path, '..'), { recursive: true })
  mkdirSync(path)
  writeFileSync(join(path, 'owner'), 'not json')
  assert.equal(inspectLock(path).state, 'corrupt')
  writeFileSync(join(path, 'owner'), '{}')
  assert.equal(inspectLock(path).state, 'corrupt')
  rmSync(join(path, 'owner'))
  mkdirSync(join(path, 'owner'))
  assert.equal(inspectLock(path).state, 'corrupt')
  rmSync(path, { recursive: true, force: true })
})

test('a dead owner blocks acquisition until explicit recovery', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  mkdirSync(join(path, '..'), { recursive: true })
  mkdirSync(path)
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ schema: 1, token: 'dead', pid: 2147483647 })}\n`)
  await assert.rejects(
    acquireLock(common, 'change', { change: 'demo', timeoutMs: 100 }),
    /held by dead process 2147483647 \(token dead\); recover it with openspec_apply_worktree action=recover scope=change expectedOwner=dead/,
  )
  assert.equal(inspectLock(path).state, 'dead')
  assert.equal(existsSync(path), true)
  rmSync(path, { recursive: true, force: true })
})

test('acquisition rejects a corrupt owner, a missing change and an unknown scope', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  mkdirSync(join(path, '..'), { recursive: true })
  mkdirSync(path)
  writeFileSync(join(path, 'owner'), 'not json')
  await assert.rejects(acquireLock(common, 'change', { change: 'demo', timeoutMs: 100 }), /no usable owner/)
  await assert.rejects(acquireLock(common, 'change', { timeoutMs: 100 }), /requires a non-empty change/)
  await assert.rejects(acquireLock(common, 'bogus', { timeoutMs: 100 }), /unknown lock scope/)
  rmSync(path, { recursive: true, force: true })
})

test('release of a missing lock is idempotent', () => {
  const root = repository()
  const common = gitCommonDir(root)
  const handle = {
    path: lockPath(common, 'change', { change: 'demo' }),
    scope: 'change',
    commonDir: common,
    owner: { token: 'gone' },
  }
  assert.deepEqual(releaseLock(handle), { released: true })
})

test('ordered acquisition releases the lifecycle lock when the change lock fails', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  mkdirSync(join(path, '..'), { recursive: true })
  mkdirSync(path)
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ schema: 1, token: 'held', pid: process.pid })}\n`)
  await assert.rejects(acquireOrdered(common, { change: 'demo', timeoutMs: 50 }), /holds the change lock/)
  assert.equal(inspectLock(lockPath(common, 'lifecycle')).state, 'missing')
  rmSync(path, { recursive: true, force: true })
})

test('recover refuses a missing change, missing token, busy recovery and corrupt lock', () => {
  const root = repository()
  const common = gitCommonDir(root)
  assert.throws(() => recoverLock(common, 'change', { expectedOwner: 'x' }), /requires a non-empty change/)
  assert.throws(() => recoverLock(common, 'change', { change: 'demo' }), /requires the expectedOwner token/)
  const path = lockPath(common, 'change', { change: 'demo' })
  mkdirSync(join(path, '..'), { recursive: true })
  mkdirSync(path)
  writeFileSync(join(path, 'owner'), 'not json')
  assert.throws(() => recoverLock(common, 'change', { change: 'demo', expectedOwner: 'x' }), /no usable owner/)
  rmSync(path, { recursive: true, force: true })
  mkdirSync(`${path}.recover.d`)
  assert.throws(
    () => recoverLock(common, 'change', { change: 'demo', expectedOwner: 'x' }),
    /another recovery holds/,
  )
  rmSync(`${path}.recover.d`, { recursive: true, force: true })
})


test('acquisition uses the default timeout for a free lock', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const handle = await acquireLock(common, 'lifecycle', { what: 'default' })
  assert.deepEqual(releaseLock(handle), { released: true })
})


test('a failed creation leaves no lock path', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  mkdirSync(dirname(path), { recursive: true })
  chmodSync(dirname(path), 0o555)
  try {
    await assert.rejects(acquireLock(common, 'change', { change: 'demo', timeoutMs: 100 }), /EACCES|EPERM|EROFS/)
  } finally {
    chmodSync(dirname(path), 0o755)
  }
  assert.equal(existsSync(path), false)
})

test('the same owner re-enters with the recorded token', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const first = await acquireLock(common, 'change', { change: 'demo' })
  const again = await acquireLock(common, 'change', { change: 'demo', reuseToken: first.owner.token })
  assert.equal(again.reused, true)
  assert.equal(again.owner.token, first.owner.token)
  releaseLock(first)
})

test('two processes recovering the same change: only one succeeds', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const path = lockPath(common, 'change', { change: 'demo' })
  mkdirSync(join(path, '..'), { recursive: true })
  mkdirSync(path)
  writeFileSync(join(path, 'owner'), `${JSON.stringify({ schema: 1, token: 'dead', pid: 2147483647 })}\n`)
  const barrier = join(temporary(), 'go')
  const children = [
    recoverChild({ common, change: 'demo', expectedOwner: 'dead', barrier }),
    recoverChild({ common, change: 'demo', expectedOwner: 'dead', barrier }),
  ]
  writeFileSync(barrier, 'go')
  const results = (await Promise.all(children)).map(({ status, out }) => {
    assert.equal(status, 0)
    return JSON.parse(out)
  })
  const recovered = results.filter((result) => result.ok === true)
  assert.equal(recovered.length, 1)
  assert.deepEqual(recovered[0].result, { recovered: true, scope: 'change' })
  assert.match(results.find((result) => result.ok === false).message, /another recovery holds|is missing/)
  assert.equal(existsSync(path), false)
})

test('different changes hold independent change locks', async () => {
  const root = repository()
  const common = gitCommonDir(root)
  const first = await acquireLock(common, 'change', { change: 'first' })
  const second = await acquireLock(common, 'change', { change: 'second' })
  assert.notEqual(first.owner.token, second.owner.token)
  assert.equal(inspectLock(first.path).state, 'alive')
  assert.equal(inspectLock(second.path).state, 'alive')
  releaseLock(first)
  releaseLock(second)
})

test('a change lock held by another process refuses a second acquisition', async (t) => {
  const root = repository()
  const common = gitCommonDir(root)
  const releaseFile = join(temporary(), 'release')
  const child = startLockChild('acquire-change', { commonDir: common, change: 'demo', releaseFile })
  t.after(() => child.child.kill('SIGKILL'))
  const ready = await child.ready
  assert.notEqual(ready.pid, process.pid)
  await assert.rejects(
    acquireLock(common, 'change', { change: 'demo', timeoutMs: 300, pollMs: 20 }),
    (error) => error.message.includes(`pid ${String(ready.pid)}`)
      && error.message.includes(ready.token),
  )
  const path = lockPath(common, 'change', { change: 'demo' })
  assert.equal(inspectLock(path).owner.pid, ready.pid)
  writeFileSync(releaseFile, 'release\n')
  await child.done
  assert.equal(inspectLock(path).state, 'missing')
})
