import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import {
  acquireInstallLockSync,
  assertResettableBrowsersPath,
  checkEnvironment,
  initEnvironment,
  inspectInstallLock,
  installLockPath,
  prepareChromium,
  releaseInstallLock,
  renderPrint,
  resolveBrowsersPath,
  resolveEnvironment,
} from '../scripts/worktree-env.mjs'
import * as worktreeEnv from '../scripts/worktree-env.mjs'
import { initFixtureRepo } from './git-fixture.mjs'

const MODULE = fileURLToPath(new URL('../scripts/worktree-env.mjs', import.meta.url))

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

function makeRepository() {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-worktree-env-'))
  initFixtureRepo(directory, ['-q'])
  git(directory, ['config', 'user.email', 'test@example.com'])
  git(directory, ['config', 'user.name', 'Test'])
  writeFileSync(join(directory, 'README.md'), '# test\n')
  writeFileSync(join(directory, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/playwright-core': { version: '1.65.1' } } }))
  git(directory, ['add', '.'])
  git(directory, ['commit', '-qm', 'initial'])
  return directory
}

function cleanup(directory) {
  rmSync(directory, { recursive: true, force: true })
}

test('resolves the main worktree, current worktree and shared paths', () => {
  const root = makeRepository()
  const linked = join(root, '..', `dsh-linked-${process.pid}-${Date.now()}`)
  try {
    git(root, ['worktree', 'add', '-q', '-b', 'linked-test', linked])
    const main = resolveEnvironment({ cwd: root, env: {} })
    assert.equal(main.mainRoot, root)
    assert.equal(main.worktree, root)
    assert.equal(main.sharedRoot, join(root, '.cache', 'openspec-flow', 'shared'))
    assert.equal(main.dshHome, join(root, '.cache', 'openspec-flow', 'dsh-home'))
    const worktree = resolveEnvironment({ cwd: linked, env: {} })
    assert.equal(worktree.mainRoot, root)
    assert.equal(worktree.worktree, linked)
    assert.equal(worktree.sharedRoot, main.sharedRoot)
    assert.equal(worktree.dshHome, join(linked, '.cache', 'openspec-flow', 'dsh-home'))
    assert.notEqual(worktree.dshHome, main.dshHome)
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', linked], { cwd: root, stdio: 'ignore' })
    cleanup(root)
  }
})

test('uses an absolute shared-root override and rejects an invalid one', () => {
  const root = makeRepository()
  try {
    const shared = join(root, 'custom-shared')
    const resolved = resolveEnvironment({ cwd: root, env: { OPENSPEC_FLOW_SHARED_ROOT: shared } })
    assert.equal(resolved.sharedRoot, shared)
    assert.equal(resolved.npmCache, join(shared, 'npm'))
    assert.throws(
      () => resolveEnvironment({ cwd: root, env: { OPENSPEC_FLOW_SHARED_ROOT: 'relative' } }),
      /must be absolute/,
    )
    assert.throws(
      () => resolveEnvironment({ cwd: root, env: { OPENSPEC_FLOW_SHARED_ROOT: '/tmp/with\nnewline' } }),
      /must not contain/,
    )
  } finally {
    cleanup(root)
  }
})

test('the shell output carries caches and a per-worktree home but no node_modules', () => {
  const root = makeRepository()
  try {
    const environment = resolveEnvironment({ cwd: root, env: {} })
    const text = renderPrint(environment)
    const sharedNpm = join(environment.sharedRoot, 'npm')
    assert.equal(environment.npmCache, sharedNpm)
    assert.ok(text.includes(`export npm_config_cache='${sharedNpm}'`))
    assert.ok(text.includes(`export OPENSPEC_FLOW_NPM_CACHE='${sharedNpm}'`))
    assert.equal(Object.hasOwn(worktreeEnv, 'resolveNpmCache'), false)
    assert.match(text, /PNPM_STORE_DIR=/)
    assert.match(text, /PLAYWRIGHT_BROWSERS_PATH=/)
    assert.match(text, /DSH_HOME=/)
    assert.doesNotMatch(text, /node_modules/)
    assert.doesNotMatch(text, /openspec-flow\/review/)
  } finally {
    cleanup(root)
  }
})

test('resolves the Playwright-version browser bucket from the lockfile', () => {
  const root = makeRepository()
  try {
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/playwright-core': { version: '1.65.1' } } }))
    const environment = resolveEnvironment({ cwd: root, env: {} })
    assert.equal(environment.browsersPath, join(environment.sharedRoot, 'browsers', 'playwright-1.65.1'))
    assert.equal(environment.installLock, join(environment.sharedRoot, 'browsers', 'playwright-1.65.1.install.lock'))
  } finally {
    cleanup(root)
  }
})

test('an unresolvable Playwright version fails instead of falling back', () => {
  const root = makeRepository()
  try {
    rmSync(join(root, 'package-lock.json'))
    assert.throws(() => resolveEnvironment({ cwd: root, env: {} }), /cannot resolve the Playwright version/)
  } finally {
    cleanup(root)
  }
})

test('resolves the lab browser path from root and environment', () => {
  const root = '/tmp/lab-root'
  assert.equal(resolveBrowsersPath({ root, env: {} }), join(root, '.cache', 'lab', 'pw-browsers'))
  assert.equal(resolveBrowsersPath({ root, env: { PLAYWRIGHT_BROWSERS_PATH: '/shared/pw' } }), '/shared/pw')
})

test('a browser reset is confined to a cache inside the repository', () => {
  const repository = mkdtempSync(join(tmpdir(), 'dsh-reset-guard-'))
  const host = mkdtempSync(join(tmpdir(), 'dsh-reset-host-'))
  const canonical = realpathSync(repository)
  const shared = join(host, 'pw-browsers')
  try {
    const browsers = join(repository, '.cache', 'lab', 'pw-browsers')
    assert.equal(assertResettableBrowsersPath({ browsersPath: browsers, root: repository }), browsers)
    mkdirSync(join(repository, 'docs'), { recursive: true })
    assert.throws(
      () => assertResettableBrowsersPath({ browsersPath: join(repository, 'docs'), root: repository }),
      /not a browser cache below/,
    )
    assert.throws(
      () => assertResettableBrowsersPath({ browsersPath: shared, root: repository }),
      (error) => {
        assert.match(error.message, /refusing to remove/)
        assert.ok(error.message.includes(shared), error.message)
        assert.ok(error.message.includes(`outside the repository at ${canonical}`), error.message)
        assert.match(error.message, /Remove that directory yourself/)
        assert.match(error.message, /PLAYWRIGHT_BROWSERS_PATH unset/)
        return true
      },
    )
    assert.throws(
      () => assertResettableBrowsersPath({ browsersPath: repository, root: repository }),
      /is the repository root itself/,
    )
  } finally {
    rmSync(repository, { recursive: true, force: true })
    rmSync(host, { recursive: true, force: true })
  }
})

test('a browser reset follows a symlinked cache directory out of the checkout', () => {
  const repository = mkdtempSync(join(tmpdir(), 'dsh-reset-link-'))
  const host = mkdtempSync(join(tmpdir(), 'dsh-reset-link-host-'))
  const outside = join(host, 'pw-browsers')
  const marker = join(outside, 'chromium-9999', 'chrome')
  mkdirSync(join(repository, '.cache'), { recursive: true })
  mkdirSync(join(outside, 'chromium-9999'), { recursive: true })
  writeFileSync(marker, 'other project')
  symlinkSync(outside, join(repository, '.cache', 'lab'))
  try {
    assert.throws(
      () => assertResettableBrowsersPath({ browsersPath: join(repository, '.cache', 'lab', 'pw-browsers'), root: repository }),
      /refusing to remove/,
    )
    assert.equal(readFileSync(marker, 'utf8'), 'other project')
  } finally {
    rmSync(repository, { recursive: true, force: true })
    rmSync(host, { recursive: true, force: true })
  }
})

test('a reset accepts the shared browser bucket below the shared root', () => {
  const main = mkdtempSync(join(tmpdir(), 'dsh-reset-main-'))
  const worktree = mkdtempSync(join(tmpdir(), 'dsh-reset-worktree-'))
  const shared = join(main, '.cache', 'openspec-flow', 'shared')
  const bucket = join(shared, 'browsers', 'playwright-1.2.3')
  const installations = []
  const install = ({ browsersPath }) => {
    installations.push(browsersPath)
    mkdirSync(browsersPath, { recursive: true })
  }
  try {
    mkdirSync(bucket, { recursive: true })
    writeFileSync(join(bucket, 'stale'), 'old')
    assert.equal(
      assertResettableBrowsersPath({ browsersPath: bucket, root: worktree, sharedRoot: shared }),
      realpathSync(bucket),
    )
    assert.deepEqual(
      prepareChromium({ browsersPath: bucket, reset: true, root: worktree, sharedRoot: shared, install }),
      { installed: true, reused: false },
    )
    assert.equal(existsSync(join(bucket, 'stale')), false)
    assert.equal(installations.length, 1)
    assert.throws(
      () => assertResettableBrowsersPath({ browsersPath: bucket, root: worktree }),
      /refusing to remove/,
    )
  } finally {
    rmSync(main, { recursive: true, force: true })
    rmSync(worktree, { recursive: true, force: true })
  }
})

test('a shared root outside the repository stays resettable', () => {
  const repository = mkdtempSync(join(tmpdir(), 'dsh-reset-override-repo-'))
  const shared = mkdtempSync(join(tmpdir(), 'dsh-reset-override-shared-'))
  const bucket = join(shared, 'browsers', 'playwright-1.2.3')
  try {
    mkdirSync(bucket, { recursive: true })
    assert.equal(
      assertResettableBrowsersPath({ browsersPath: bucket, root: repository, sharedRoot: shared }),
      realpathSync(bucket),
    )
    assert.throws(
      () => assertResettableBrowsersPath({ browsersPath: shared, root: repository, sharedRoot: shared }),
      /refusing to remove/,
    )
  } finally {
    rmSync(repository, { recursive: true, force: true })
    rmSync(shared, { recursive: true, force: true })
  }
})

test('an apply worktree below the shared root does not widen the guard', () => {
  const main = mkdtempSync(join(tmpdir(), 'dsh-reset-apply-main-'))
  const shared = join(main, '.cache', 'openspec-flow', 'shared')
  const worktree = join(main, '.cache', 'openspec-flow', 'worktrees', 'key')
  const bucket = join(shared, 'browsers', 'playwright-1.2.3')
  try {
    mkdirSync(join(worktree, 'docs'), { recursive: true })
    mkdirSync(join(worktree, 'node_modules'), { recursive: true })
    mkdirSync(bucket, { recursive: true })
    for (const refused of [worktree, join(worktree, 'docs'), join(worktree, 'node_modules')]) {
      assert.throws(
        () => assertResettableBrowsersPath({ browsersPath: refused, root: worktree, sharedRoot: shared }),
        /refusing to remove/,
      )
    }
    assert.throws(
      () => assertResettableBrowsersPath({ browsersPath: join(main, '.cache', 'openspec-flow', 'worktrees'), root: worktree, sharedRoot: shared }),
      /refusing to remove/,
    )
    assert.equal(
      assertResettableBrowsersPath({ browsersPath: bucket, root: worktree, sharedRoot: shared }),
      realpathSync(bucket),
    )
    assert.equal(
      assertResettableBrowsersPath({ browsersPath: join(worktree, '.cache', 'lab', 'pw-browsers'), root: worktree, sharedRoot: shared }),
      join(realpathSync(worktree), '.cache', 'lab', 'pw-browsers'),
    )
  } finally {
    rmSync(main, { recursive: true, force: true })
  }
})

test('a reset from the main checkout refuses the plugin worktrees', () => {
  const main = mkdtempSync(join(tmpdir(), 'dsh-reset-checkout-main-'))
  const key = mkdtempSync(join(tmpdir(), 'dsh-reset-checkout-key-'))
  const shared = join(main, '.cache', 'openspec-flow', 'shared')
  const bucket = join(shared, 'browsers', 'playwright-1.2.3')
  try {
    mkdirSync(join(main, '.cache', 'openspec-flow', 'worktrees', 'key'), { recursive: true })
    mkdirSync(join(main, '.cache', 'lab'), { recursive: true })
    mkdirSync(join(key, '.cache'), { recursive: true })
    mkdirSync(join(key, 'docs'), { recursive: true })
    mkdirSync(bucket, { recursive: true })
    for (const refused of [
      join(main, '.cache', 'openspec-flow'),
      join(main, '.cache', 'openspec-flow', 'worktrees'),
      join(main, '.cache', 'openspec-flow', 'worktrees', 'key'),
      join(key, '.cache'),
      join(key, 'docs'),
    ]) {
      assert.throws(
        () => assertResettableBrowsersPath({ browsersPath: refused, root: main, sharedRoot: shared }),
        /refusing to remove/,
        `${refused} must be refused when bootstrap runs in the main checkout`,
      )
    }
    assert.equal(
      assertResettableBrowsersPath({ browsersPath: join(main, '.cache', 'lab', 'pw-browsers'), root: main, sharedRoot: shared }),
      join(realpathSync(main), '.cache', 'lab', 'pw-browsers'),
    )
    assert.equal(
      assertResettableBrowsersPath({ browsersPath: bucket, root: main, sharedRoot: shared }),
      realpathSync(bucket),
    )
  } finally {
    rmSync(main, { recursive: true, force: true })
    rmSync(key, { recursive: true, force: true })
  }
})

test('a symlinked cache directory does not widen the reset guard', () => {
  const main = mkdtempSync(join(tmpdir(), 'dsh-reset-link-cache-'))
  const disk = mkdtempSync(join(tmpdir(), 'dsh-reset-link-cache-disk-'))
  const shared = join(main, '.cache', 'openspec-flow', 'shared')
  const bucket = join(shared, 'browsers', 'playwright-1.2.3')
  try {
    symlinkSync(disk, join(main, '.cache'))
    mkdirSync(join(main, '.cache', 'openspec-flow', 'worktrees', 'key'), { recursive: true })
    mkdirSync(bucket, { recursive: true })
    for (const refused of [
      join(main, '.cache', 'openspec-flow'),
      join(main, '.cache', 'openspec-flow', 'worktrees'),
      join(main, '.cache', 'openspec-flow', 'worktrees', 'key'),
    ]) {
      assert.throws(
        () => assertResettableBrowsersPath({ browsersPath: refused, root: main, sharedRoot: shared }),
        /refusing to remove/,
        `${refused} must be refused even when .cache is a symlink`,
      )
    }
    assert.equal(
      assertResettableBrowsersPath({ browsersPath: join(main, '.cache', 'lab', 'pw-browsers'), root: main, sharedRoot: shared }),
      join(realpathSync(disk), 'lab', 'pw-browsers'),
    )
    assert.equal(
      assertResettableBrowsersPath({ browsersPath: bucket, root: main, sharedRoot: shared }),
      realpathSync(bucket),
    )
  } finally {
    rmSync(main, { recursive: true, force: true })
    rmSync(disk, { recursive: true, force: true })
  }
})

test('a reset refuses a shared browser directory and leaves it alone', () => {
  const repository = mkdtempSync(join(tmpdir(), 'dsh-reset-repo-'))
  const shared = mkdtempSync(join(tmpdir(), 'dsh-reset-shared-'))
  const marker = join(shared, 'chromium-9999', 'chrome')
  let installs = 0
  mkdirSync(join(shared, 'chromium-9999'), { recursive: true })
  writeFileSync(marker, 'other project')
  try {
    assert.throws(
      () => prepareChromium({ browsersPath: shared, reset: true, root: repository, install: () => { installs += 1 } }),
      /refusing to remove/,
    )
    assert.equal(readFileSync(marker, 'utf8'), 'other project')
    assert.equal(installs, 0)
    assert.equal(existsSync(installLockPath(shared)), false)
  } finally {
    rmSync(repository, { recursive: true, force: true })
    rmSync(shared, { recursive: true, force: true })
  }
})

test('prepareChromium installs once, reuses the browser and resets under the lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-chromium-'))
  const browsers = join(root, '.cache', 'pw-browsers')
  const installations = []
  const install = ({ browsersPath }) => {
    installations.push(browsersPath)
    mkdirSync(join(browsersPath, 'chrome-linux'), { recursive: true })
    writeFileSync(join(browsersPath, 'chrome-linux', 'chrome'), '')
  }
  try {
    assert.deepEqual(prepareChromium({ browsersPath: browsers, install }), { installed: true, reused: false })
    assert.deepEqual(prepareChromium({ browsersPath: browsers, install }), { installed: false, reused: true })
    assert.deepEqual(prepareChromium({ browsersPath: browsers, reset: true, root, install }), { installed: true, reused: false })
    assert.equal(installations.length, 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a Chromium bucket writes a marker and an unmarked bucket is not reused', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-chromium-marker-'))
  try {
    mkdirSync(join(root, 'node_modules', 'playwright-core'), { recursive: true })
    writeFileSync(join(root, 'node_modules', 'playwright-core', 'package.json'), '{"version":"1.65.1"}\n')
    writeFileSync(join(root, 'node_modules', 'playwright-core', 'browsers.json'), JSON.stringify({ browsers: [
      { name: 'chromium', revision: '1255' },
      { name: 'chromium-headless-shell', revision: '1255' },
      { name: 'ffmpeg', revision: '1013' },
    ] }))
    const browsers = join(root, 'browsers', 'playwright-1.65.1')
    const install = ({ browsersPath }) => {
      mkdirSync(join(browsersPath, 'chrome'), { recursive: true })
      writeFileSync(join(browsersPath, 'chrome', 'chrome'), '')
    }
    prepareChromium({ browsersPath: browsers, cwd: root, install, writeMarker: true, requireMarker: true })
    const marker = JSON.parse(readFileSync(join(browsers, '.complete.json'), 'utf8'))
    assert.equal(marker.playwrightVersion, '1.65.1')
    assert.deepEqual(marker.revisions, { chromium: '1255', headlessShell: '1255', ffmpeg: '1013' })
    let installed = 0
    prepareChromium({ browsersPath: browsers, cwd: root, install: (options) => { installed += 1; install(options) }, requireMarker: true })
    assert.equal(installed, 0)
    rmSync(join(browsers, '.complete.json'))
    prepareChromium({ browsersPath: browsers, cwd: root, install: (options) => { installed += 1; install(options) }, requireMarker: true })
    assert.equal(installed, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a stale install lock is reclaimed and a live lock times out with the owner', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-lock-'))
  const browsers = join(root, '.cache', 'pw-browsers')
  const lock = installLockPath(browsers)
  mkdirSync(lock, { recursive: true })
  writeFileSync(join(lock, 'owner.json'), `${JSON.stringify({ schema: 1, token: 'dead', pid: 2_147_483_647, what: 'old' })}\n`)
  try {
    const result = prepareChromium({
      browsersPath: browsers,
      install: () => {
        mkdirSync(join(browsers, 'chrome'), { recursive: true })
        writeFileSync(join(browsers, 'chrome', 'chrome'), '')
      },
    })
    assert.equal(result.installed, true)
    assert.equal(inspectInstallLock(lock).held, false)
    const held = acquireInstallLockSync(lock, 'test', { timeoutMs: 1000 })
    try {
      assert.equal(inspectInstallLock(lock).held, true)
      assert.throws(
        () => prepareChromium({ browsersPath: browsers, install: () => {}, timeoutMs: 30, pollMs: 5 }),
        (error) => error.message.includes('timed out waiting for') &&
          error.message.includes(`held by pid ${String(process.pid)} (test)`),
      )
      assert.equal(existsSync(join(lock, 'owner.json')), true, 'a live lock is not removed on timeout')
    } finally {
      releaseInstallLock(held)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an ownerless install lock is reclaimed only after the grace period', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-lock-ownerless-'))
  const lock = join(root, '.install.lock')
  mkdirSync(lock)
  try {
    assert.throws(
      () => acquireInstallLockSync(lock, 'test', { timeoutMs: 30, pollMs: 5 }),
      (error) => error.message.includes('no owner') && error.message.includes('reclaimed after 5s'),
      'a freshly created ownerless lock is treated as still being created',
    )
    assert.equal(existsSync(lock), true, 'a young ownerless lock is left alone')
    const old = new Date(Date.now() - 60_000)
    utimesSync(lock, old, old)
    const handle = acquireInstallLockSync(lock, 'test', { timeoutMs: 1000 })
    try {
      const owner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'))
      assert.equal(owner.what, 'test')
      assert.equal(owner.pid, process.pid)
      assert.deepEqual(readdirSync(root), ['.install.lock'], 'the staging directory is gone')
    } finally {
      releaseInstallLock(handle)
    }
    assert.equal(existsSync(lock), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an unreadable owner record is reclaimed instead of spinning past the deadline', () => {
  for (const text of ['', '{"schema":1,"pid":']) {
    const root = mkdtempSync(join(tmpdir(), 'dsh-lock-unreadable-'))
    const lock = join(root, '.install.lock')
    mkdirSync(lock)
    writeFileSync(join(lock, 'owner.json'), text)
    const old = new Date(Date.now() - 60_000)
    utimesSync(lock, old, old)
    const clock = Date.now()
    let ticks = 0
    try {
      const handle = acquireInstallLockSync(lock, 'unreadable', {
        timeoutMs: 50,
        pollMs: 1,
        now: () => {
          ticks += 1
          if (ticks > 400) throw new Error('the acquisition loop spun without sleeping')
          return clock
        },
        sleep: () => {},
      })
      try {
        assert.equal(JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')).what, 'unreadable')
      } finally {
        releaseInstallLock(handle)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

test('releasing the install lock moves it aside instead of deleting it in place', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-lock-release-'))
  const lock = join(root, '.install.lock')
  const handle = acquireInstallLockSync(lock, 'release', { timeoutMs: 1000 })
  const renamed = []
  const removed = []
  try {
    releaseInstallLock(handle, {
      rename: (from, to) => {
        renamed.push([from, to])
        renameSync(from, to)
      },
      remove: (path, options) => {
        removed.push(path)
        rmSync(path, options)
      },
    })
    assert.deepEqual(renamed.map(([from]) => from), [lock], 'the lock is moved aside in one step')
    assert.equal(removed.includes(lock), false, 'the lock directory is never deleted in place')
    assert.equal(existsSync(lock), false)
    assert.equal(readdirSync(root).some((name) => name.startsWith('.install.lock.stale-')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an acquisition sweeps staging and trash directories a killed process left behind', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-lock-debris-'))
  const lock = join(root, '.install.lock')
  const old = new Date(Date.now() - 60_000)
  for (const name of ['.install.lock.tmp-1-1', '.install.lock.stale-1-2']) {
    mkdirSync(join(root, name))
    utimesSync(join(root, name), old, old)
  }
  mkdirSync(join(root, '.install.lock.tmp-fresh-3'))
  const handle = acquireInstallLockSync(lock, 'sweep', { timeoutMs: 1000 })
  try {
    assert.deepEqual(readdirSync(root).sort(), ['.install.lock', '.install.lock.tmp-fresh-3'])
  } finally {
    releaseInstallLock(handle)
    rmSync(root, { recursive: true, force: true })
  }
})

// This checks the published post-state only. Atomicity is guarded by the
// ownerless test above, which fails when the owner is written after the lock
// directory is created; a mid-acquisition observer cannot be made reliable.
test('the published install lock carries its owner and leaves no staging directory behind', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-lock-atomic-'))
  const lock = join(root, '.install.lock')
  const handle = acquireInstallLockSync(lock, 'atomic', { timeoutMs: 1000 })
  try {
    assert.equal(JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')).what, 'atomic')
    assert.deepEqual(readdirSync(root), ['.install.lock'], 'no staging or stale directory is left behind')
  } finally {
    releaseInstallLock(handle)
  }
  rmSync(root, { recursive: true, force: true })
})

test('two worktree preparations serialize and one Chromium install wins', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-prepare-'))
  const browsers = join(root, '.cache', 'pw-browsers')
  const counter = join(root, 'installs.txt')
  const worker = join(root, 'worker.mjs')
  writeFileSync(worker, `
    import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
    import { join } from 'node:path'
    import { prepareChromium } from ${JSON.stringify(pathToFileURL(MODULE).href)}
    const browsers = process.argv[2]
    const counter = process.argv[3]
    prepareChromium({
      browsersPath: browsers,
      install: () => {
        appendFileSync(counter, 'install\\n')
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250)
        mkdirSync(join(browsers, 'chrome'), { recursive: true })
        writeFileSync(join(browsers, 'chrome', 'chrome'), '')
      },
    })
  `)
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker, browsers, counter], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr || `exit ${code}`)))
  })
  try {
    await Promise.all([run(), run()])
    assert.equal(readFileSync(counter, 'utf8').trim().split('\n').length, 1)
    assert.equal(existsSync(join(browsers, 'chrome', 'chrome')), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a reset blocks on the held lock and keeps the browser until release', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-reset-'))
  const browsers = join(root, '.cache', 'pw-browsers')
  const marker = join(browsers, 'chrome', 'chrome')
  let installs = 0
  mkdirSync(join(browsers, 'chrome'), { recursive: true })
  writeFileSync(marker, 'present')
  const install = () => {
    installs += 1
    mkdirSync(join(browsers, 'chrome'), { recursive: true })
    writeFileSync(marker, 'installed')
  }
  const held = acquireInstallLockSync(installLockPath(browsers), 'parent', { timeoutMs: 1000 })
  try {
    assert.throws(
      () => prepareChromium({ browsersPath: browsers, reset: true, root, install, timeoutMs: 30, pollMs: 5 }),
      /timed out waiting/,
    )
    assert.equal(existsSync(marker), true)
    assert.equal(installs, 0)
  } finally {
    releaseInstallLock(held)
  }
  try {
    assert.deepEqual(prepareChromium({ browsersPath: browsers, reset: true, root, install }), { installed: true, reused: false })
    assert.equal(installs, 1)
    assert.equal(readFileSync(marker, 'utf8'), 'installed')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check reports missing paths, a mismatched inherited DSH_HOME and a held lock', () => {
  const root = makeRepository()
  const shared = join(root, 'shared')
  const environment = resolveEnvironment({ cwd: root, env: { OPENSPEC_FLOW_SHARED_ROOT: shared } })
  const fakeSpawn = () => ({ status: 0, stdout: '12.6.0\n' })
  try {
    const missing = checkEnvironment({ environment, env: {}, spawn: fakeSpawn })
    assert.equal(missing.ok, false)
    assert.ok(missing.errors.some((line) => line.includes('shared root')))
    mkdirSync(join(shared, 'npm'), { recursive: true })
    mkdirSync(join(shared, 'pnpm-store'), { recursive: true })
    mkdirSync(join(environment.browsersPath, 'chrome'), { recursive: true })
    writeFileSync(join(environment.browsersPath, 'chrome', 'chrome'), '')
    mkdirSync(environment.dshHome, { recursive: true })
    const mismatched = checkEnvironment({ environment, env: { DSH_HOME: '/other/home' }, spawn: fakeSpawn })
    assert.equal(mismatched.ok, false)
    assert.ok(mismatched.errors.some((line) => line.includes('inherited DSH_HOME')))
    const held = acquireInstallLockSync(environment.installLock, 'test', { timeoutMs: 1000 })
    try {
      const locked = checkEnvironment({ environment, env: {}, spawn: fakeSpawn })
      assert.equal(locked.lock.held, true)
      assert.equal(locked.lock.state, 'alive')
    } finally {
      releaseInstallLock(held)
    }
  } finally {
    cleanup(root)
  }
})

test('init creates the shared layout and can prepare Chromium', () => {
  const root = makeRepository()
  const shared = join(root, 'shared')
  const environment = resolveEnvironment({ cwd: root, env: { OPENSPEC_FLOW_SHARED_ROOT: shared } })
  try {
    initEnvironment({
      environment,
      browser: true,
      install: ({ browsersPath }) => {
        mkdirSync(join(browsersPath, 'chrome'), { recursive: true })
        writeFileSync(join(browsersPath, 'chrome', 'chrome'), '')
      },
    })
    for (const directory of [environment.sharedRoot, environment.npmCache, environment.pnpmStore, environment.browsersPath, environment.dshHome]) {
      assert.equal(existsSync(directory), true, directory)
    }
    assert.equal(checkEnvironment({ environment, env: {}, spawn: () => ({ status: 0, stdout: '12.6.0\n' }) }).ok, true)
    assert.equal(existsSync(join(shared, 'node_modules')), false)
  } finally {
    cleanup(root)
  }
})
