#!/usr/bin/env node
/**
 * Repository-side development environment for apply worktrees.
 *
 * It resolves the main worktree, exports shared package/browser cache paths and
 * a per-worktree DSH home, and serializes Chromium preparation. It never reads
 * or writes plugin worktree state, review records, locks or landed manifests.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { findBrowserExecutable } from './lab/core/doctor.mjs'
import { chromiumBucket, resolvePlaywrightVersion } from './toolchain.mjs'

/** Environment variable for an alternate shared root. */
export const SHARED_ROOT_ENV = 'OPENSPEC_FLOW_SHARED_ROOT'
/** The lock directory used by every Chromium preparation. */
export const INSTALL_LOCK_NAME = '.install.lock'
/** Default wait for a Chromium preparation lock. */
export const INSTALL_LOCK_TIMEOUT_MS = 10 * 60_000
/** How long an ownerless lock directory may exist before it is reclaimed. */
const INSTALL_LOCK_GRACE_MS = 5_000

/**
 * Run git with a working directory.
 * @param cwd - working directory.
 * @param args - git arguments.
 * @returns trimmed stdout, or undefined on failure.
 */
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  if (result.status !== 0) return undefined
  return result.stdout.trim()
}

/**
 * The current worktree top level.
 * @param cwd - any directory inside the worktree.
 * @returns the absolute top level.
 * @throws when the directory is not inside a git worktree.
 */
export function currentWorktree(cwd = process.cwd()) {
  const value = git(cwd, ['rev-parse', '--show-toplevel'])
  if (value === undefined || value === '') {
    throw new Error(`cannot resolve the current worktree from ${cwd}: git rev-parse --show-toplevel named none`)
  }
  return value
}

/**
 * The main worktree of the repository, as git lists it first.
 * @param cwd - any directory inside a checkout.
 * @returns the absolute main worktree path.
 * @throws when git lists no worktree.
 */
export function mainWorktree(cwd = process.cwd()) {
  const value = git(cwd, ['worktree', 'list', '--porcelain'])
  if (value === undefined) {
    throw new Error(`cannot resolve the main worktree from ${cwd}: git worktree list failed`)
  }
  const line = value.split('\n').find((entry) => entry.startsWith('worktree '))
  if (line === undefined) throw new Error(`cannot resolve the main worktree from ${cwd}: git worktree list named none`)
  return line.slice('worktree '.length)
}

/**
 * Reject a shared root that is not an absolute usable path.
 * @param value - the override value.
 * @returns the value.
 */
export function assertAbsolutePath(value) {
  if (typeof value !== 'string' || value === '') {
    throw new Error(`${SHARED_ROOT_ENV} must be a non-empty absolute path`)
  }
  if (/[\0\r\n]/u.test(value)) {
    throw new Error(`${SHARED_ROOT_ENV} must not contain NUL, CR or LF: ${JSON.stringify(value)}`)
  }
  if (!isAbsolute(value)) throw new Error(`${SHARED_ROOT_ENV} must be absolute: ${JSON.stringify(value)}`)
  return value
}

/**
 * Resolve the worktree environment.
 * @param options - cwd and environment.
 * @returns every exported path.
 */
export function resolveEnvironment({ cwd = process.cwd(), env = process.env } = {}) {
  const worktree = currentWorktree(cwd)
  const main = mainWorktree(cwd)
  const override = env[SHARED_ROOT_ENV]
  const sharedRoot = override === undefined || override === '' ? join(main, '.cache', 'openspec-flow', 'shared') : assertAbsolutePath(override)
  const browsersPath = (() => {
    const explicit = env.PLAYWRIGHT_BROWSERS_PATH
    if (explicit !== undefined && explicit.trim() !== '') {
      return isAbsolute(explicit) ? explicit : resolve(worktree, explicit)
    }
    return chromiumBucket(sharedRoot, resolvePlaywrightVersion(worktree))
  })()
  return {
    mainRoot: main,
    worktree,
    sharedRoot,
    npmCache: join(sharedRoot, 'npm'),
    pnpmStore: join(sharedRoot, 'pnpm-store'),
    browsersPath,
    dshHome: join(worktree, '.cache', 'openspec-flow', 'dsh-home'),
    installLock: installLockPath(browsersPath),
  }
}

/**
 * Resolve a browser path from the environment.
 * @param options - lab or repository root, and environment.
 * @returns the absolute browser path.
 */
export function resolveBrowsersPath({ root = process.cwd(), env = process.env } = {}) {
  const value = env.PLAYWRIGHT_BROWSERS_PATH
  if (value === undefined || value.trim() === '') return join(root, '.cache', 'lab', 'pw-browsers')
  return isAbsolute(value) ? value : resolve(root, value)
}

/** Quote one value for POSIX shell. */
function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

/**
 * Render shell exports.
 * @param environment - resolved environment.
 * @returns one export per line.
 */
export function renderPrint(environment) {
  return [
    `export OPENSPEC_FLOW_MAIN=${shellQuote(environment.mainRoot)}`,
    `export OPENSPEC_FLOW_SHARED=${shellQuote(environment.sharedRoot)}`,
    `export npm_config_cache=${shellQuote(environment.npmCache)}`,
    `export OPENSPEC_FLOW_NPM_CACHE=${shellQuote(environment.npmCache)}`,
    `export PNPM_STORE_DIR=${shellQuote(environment.pnpmStore)}`,
    `export PLAYWRIGHT_BROWSERS_PATH=${shellQuote(environment.browsersPath)}`,
    `export DSH_HOME=${shellQuote(environment.dshHome)}`,
  ].join('\n')
}

/**
 * Render the environment as JSON.
 * @param environment - resolved environment.
 * @returns the JSON text.
 */
export function renderJson(environment) {
  return `${JSON.stringify(environment, null, 2)}\n`
}

/** The lock path for one browser directory. */
export function installLockPath(browsersPath) {
  const target = resolve(browsersPath)
  return join(dirname(target), `${basename(target)}${INSTALL_LOCK_NAME}`)
}

/**
 * Whether a pid names a live process.
 * @param pid - process id.
 * @returns true when alive.
 */
export function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error?.code === 'ESRCH') return false
    if (error?.code === 'EPERM') return true
    throw error
  }
}

/** Read the owner text, or undefined. */
function readOwnerText(lockPath) {
  try {
    return readFileSync(join(lockPath, 'owner.json'), 'utf8')
  } catch {
    return undefined
  }
}

/**
 * Inspect one install lock without removing it.
 * @param lockPath - lock directory.
 * @param isAlive - liveness probe.
 * @returns `{ held, state, owner }`.
 */
export function inspectInstallLock(lockPath, isAlive = processAlive) {
  if (!existsSync(lockPath)) return { held: false, state: 'missing' }
  const text = readOwnerText(lockPath)
  if (text === undefined) return { held: true, state: 'unusable' }
  try {
    const owner = JSON.parse(text)
    if (!Number.isInteger(owner?.pid)) return { held: true, state: 'unusable', owner }
    return { held: true, state: isAlive(owner.pid) ? 'alive' : 'dead', owner }
  } catch {
    return { held: true, state: 'unusable' }
  }
}

let tokenCounter = 0

/**
 * Move one lock directory aside and delete it there, so a lock another process
 * has just created is never removed in place.
 * @param lockPath - lock directory to move aside.
 * @param seams - rename and remove seams.
 * @returns true when the directory was moved aside and deleted.
 */
function discardInstallLock(lockPath, { rename = renameSync, remove = rmSync } = {}) {
  const trash = `${lockPath}.stale-${String(process.pid)}-${String(++tokenCounter)}`
  try {
    rename(lockPath, trash)
  } catch {
    return false
  }
  remove(trash, { recursive: true, force: true })
  return true
}

/**
 * Publish a fresh lock directory with its owner record in one rename.
 * @param lockPath - lock directory.
 * @param what - operation label.
 * @param now - clock.
 * @returns a release handle, or undefined when another process holds the lock.
 */
function publishInstallLock(lockPath, what, now) {
  if (existsSync(lockPath)) return undefined
  const token = `${String(process.pid)}-${now().toString(36)}-${String(++tokenCounter)}`
  const staging = `${lockPath}.tmp-${token}`
  try {
    mkdirSync(staging)
    const owner = { schema: 1, token, pid: process.pid, at: new Date(now()).toISOString(), what }
    writeFileSync(join(staging, 'owner.json'), `${JSON.stringify(owner)}\n`, { flag: 'wx' })
    renameSync(staging, lockPath)
    return { lockPath, token }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    if (error?.code !== 'EEXIST' && error?.code !== 'ENOTEMPTY') throw error
    return undefined
  }
}

/**
 * Remove lock debris a killed creator or reclaimer left behind, once it is old
 * enough that no live process can still be writing it.
 * @param lockPath - lock directory.
 * @param now - clock.
 * @returns nothing.
 */
function sweepInstallLockDebris(lockPath, now) {
  const parent = dirname(lockPath)
  const prefix = basename(lockPath)
  let entries
  try {
    entries = readdirSync(parent)
  } catch {
    return
  }
  for (const name of entries) {
    if (!name.startsWith(`${prefix}.tmp-`) && !name.startsWith(`${prefix}.stale-`)) continue
    const path = join(parent, name)
    let age = 0
    try {
      age = now() - statSync(path).mtimeMs
    } catch {
      continue
    }
    if (age > INSTALL_LOCK_GRACE_MS) rmSync(path, { recursive: true, force: true })
  }
}

/** How long an existing lock directory has been in place, or undefined. */
function lockAge(lockPath, now) {
  try {
    return now() - statSync(lockPath).mtimeMs
  } catch {
    return undefined
  }
}

/** The timeout error for one lock, naming the owner when there is one. */
function installLockTimeout(lockPath, inspection) {
  const owner = inspection.owner
  const holder = owner === undefined || !Number.isInteger(owner.pid)
    ? ` (no owner; an ownerless lock is reclaimed after ${String(INSTALL_LOCK_GRACE_MS / 1_000)}s)`
    : ` held by pid ${String(owner.pid)} (${String(owner.what ?? 'unknown')})`
  return new Error(`timed out waiting for ${lockPath}${holder}`)
}

/**
 * Acquire the install lock synchronously.
 * @param lockPath - lock directory.
 * @param what - operation label.
 * @param options - timeout, poll, liveness and clock.
 * @returns a release handle.
 */
export function acquireInstallLockSync(lockPath, what, options = {}) {
  const {
    timeoutMs = INSTALL_LOCK_TIMEOUT_MS,
    pollMs = 100,
    now = Date.now,
    isAlive = processAlive,
    sleep = sleepSync,
  } = options
  const deadline = now() + timeoutMs
  mkdirSync(dirname(lockPath), { recursive: true })
  sweepInstallLockDebris(lockPath, now)
  for (;;) {
    const published = publishInstallLock(lockPath, what, now)
    if (published !== undefined) return published
    const text = readOwnerText(lockPath)
    const inspection = inspectInstallLock(lockPath, isAlive)
    let reclaimed = false
    if (inspection.state === 'dead') {
      if (readOwnerText(lockPath) === text) reclaimed = discardInstallLock(lockPath)
    } else if (inspection.state === 'unusable') {
      const age = lockAge(lockPath, now)
      if (age !== undefined && age > INSTALL_LOCK_GRACE_MS && readOwnerText(lockPath) === text) {
        reclaimed = discardInstallLock(lockPath)
      }
    }
    if (reclaimed) {
      const retried = publishInstallLock(lockPath, what, now)
      if (retried !== undefined) return retried
    }
    if (now() >= deadline) throw installLockTimeout(lockPath, inspection)
    sleep(pollMs)
  }
}

/** Release one install lock if this process still owns it. */
export function releaseInstallLock(handle, seams = {}) {
  const text = readOwnerText(handle.lockPath)
  if (text === undefined) return
  try {
    const owner = JSON.parse(text)
    if (owner?.token !== handle.token) return
  } catch {
    return
  }
  discardInstallLock(handle.lockPath, seams)
}

/**
 * Run work while holding the install lock.
 * @param lockPath - lock directory.
 * @param what - operation label.
 * @param work - work to run.
 * @param options - acquisition options.
 * @returns the work result.
 */
export function withInstallLockSync(lockPath, what, work, options = {}) {
  const handle = acquireInstallLockSync(lockPath, what, options)
  try {
    return work()
  } finally {
    releaseInstallLock(handle)
  }
}

/** Sleep synchronously. */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * Install Chromium into one browser directory.
 * @param options - browser path, download host, cwd and spawn seam.
 * @returns nothing.
 */
export function installChromium({ browsersPath, host, cwd = process.cwd(), spawn = spawnSync } = {}) {
  const cli = join(cwd, 'node_modules', 'playwright', 'cli.js')
  if (!existsSync(cli)) throw new Error(`the local Playwright CLI is missing at ${cli}; run npm ci first`)
  const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsersPath }
  if (host !== undefined) env.PLAYWRIGHT_DOWNLOAD_HOST = host
  const result = spawn(process.execPath, [cli, 'install', 'chromium'], { cwd, env, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`playwright install chromium exited ${String(result.status ?? 'unknown')}`)
}

/** The directory, relative to a repository root, that a reset may delete below. */
const CACHE_DIRECTORY = '.cache'

/**
 * Canonicalize a path whose tail may not exist yet.
 *
 * The nearest existing ancestor is resolved with `realpathSync`, so a symlinked
 * parent cannot smuggle a target outside the cache the guard accepts, and the
 * missing tail is appended unchanged.
 * @param path - the path to canonicalize.
 * @returns the canonical absolute path.
 */
function canonicalPath(path) {
  const missing = []
  let current = resolve(path)
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) return current
    missing.unshift(basename(current))
    current = parent
  }
  return join(realpathSync(current), ...missing)
}

/**
 * Report whether one canonical path lies strictly below another.
 * @param target - the canonical target.
 * @param root - the canonical directory that must contain it.
 * @returns whether the target is a strict descendant.
 */
function isBelow(target, root) {
  const relativePath = relative(root, target)
  return relativePath !== '' && relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath)
}

/**
 * Report whether a canonical path lies strictly below one root's cache.
 * @param target - the canonical target.
 * @param root - the canonical repository root.
 * @returns whether the target is inside `<root>/.cache`.
 */
function isBelowCache(target, root) {
  return isBelow(target, canonicalPath(join(root, CACHE_DIRECTORY)))
}

/**
 * Refuse a browser directory that a reset must not remove.
 *
 * `--reset-browsers` deletes the directory recursively, so it may only touch a
 * browser cache this repository owns: a directory below the checkout's `.cache`,
 * such as the default `.cache/lab/pw-browsers`, or below the resolved shared
 * root, which carries the shared `browsers` bucket and any
 * `OPENSPEC_FLOW_SHARED_ROOT` override. The whole repository is never accepted,
 * and neither is the plugin's own cache: a plugin-created apply worktree lives at
 * `<main>/.cache/openspec-flow/worktrees/<key>`, so allowing the whole of
 * `<main>/.cache` - which is what `root` is when bootstrap runs in the main
 * checkout - would accept that worktree's root, tracked files and
 * `node_modules` too. `.cache/openspec-flow` and the `worktrees` tree below it
 * are therefore refused, while the shared browser bucket below the same
 * directory stays accepted through the shared-root check.
 * `PLAYWRIGHT_BROWSERS_PATH` can name a cache shared with other projects or with
 * the host, and removing that would delete browsers this repository does not
 * own. Both the target and the accepted roots are canonicalized, so a symlinked
 * parent cannot redirect the deletion, and a tracked directory such as `docs` is
 * refused even though it is inside the repository.
 * @param options - browser path, the checkout root and the resolved shared root.
 * @returns the resolved browser path when a reset may remove it.
 * @throws when the path is a root, a non-cache directory or outside the accepted caches.
 */
export function assertResettableBrowsersPath({ browsersPath, root, sharedRoot }) {
  const target = canonicalPath(browsersPath)
  const repository = canonicalPath(root)
  const cache = join(repository, CACHE_DIRECTORY)
  const shared = sharedRoot === undefined || sharedRoot === null ? undefined : canonicalPath(sharedRoot)
  // Canonicalize the exclusions too: a symlinked `.cache` makes the textual
  // paths differ from the canonical target, so the exclusion would silently
  // stop matching and the apply worktree would be accepted.
  const pluginCache = canonicalPath(join(cache, 'openspec-flow'))
  const pluginWorktrees = canonicalPath(join(pluginCache, 'worktrees'))
  const checkout = target === pluginCache || target === pluginWorktrees || isBelow(target, pluginWorktrees)
  if (isBelowCache(target, repository) && !checkout) return target
  if (shared !== undefined && isBelow(target, shared)) return target
  const relativePath = relative(repository, target)
  const outside = relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)
  const where = relativePath === ''
    ? 'is the repository root itself'
    : outside
      ? `is outside the repository at ${repository} and the shared root`
      : checkout
        ? 'holds the plugin apply worktrees rather than a browser cache'
        : `is repository content but not a browser cache below ${cache}`
  const sharedNote = shared === undefined ? '' : ` or below the shared root ${shared}`
  throw new Error(
    `refusing to remove ${target}: --reset-browsers only removes a browser cache below ${cache}${sharedNote}, and ${target} ${where}. Remove that directory yourself, or run --reset-browsers with PLAYWRIGHT_BROWSERS_PATH unset to reset the repository's own browser bucket.`,
  )
}

/**
 * Prepare Chromium under the shared lock.
 * @param options - browser path, reset flag, repository roots, host, install seam and lock options.
 * @returns `{ installed, reused }`.
 */
export function prepareChromium({
  browsersPath,
  reset = false,
  root = process.cwd(),
  sharedRoot,
  host,
  install = installChromium,
  cwd = process.cwd(),
  requireMarker = false,
  writeMarker = false,
  isAlive = processAlive,
  timeoutMs,
  pollMs,
} = {}) {
  if (reset) assertResettableBrowsersPath({ browsersPath, root, sharedRoot })
  const lockPath = installLockPath(browsersPath)
  const markerPath = join(browsersPath, '.complete.json')
  return withInstallLockSync(lockPath, 'chromium', () => {
    if (reset) rmSync(browsersPath, { recursive: true, force: true })
    if (!reset && findBrowserExecutable(browsersPath) !== undefined) {
      if (!requireMarker || existsSync(markerPath)) return { installed: false, reused: true }
    }
    install({ browsersPath, host, cwd })
    if (writeMarker) {
      const packagePath = join(cwd, 'node_modules', 'playwright-core', 'package.json')
      const browsersFile = join(cwd, 'node_modules', 'playwright-core', 'browsers.json')
      if (!existsSync(packagePath) || !existsSync(browsersFile)) {
        throw new Error(`cannot record the Chromium revisions under ${cwd}; run npm ci first`)
      }
      const playwrightVersion = JSON.parse(readFileSync(packagePath, 'utf8')).version
      const parsed = JSON.parse(readFileSync(browsersFile, 'utf8'))
      const byName = new Map((parsed.browsers ?? []).map((entry) => [entry.name, entry]))
      const revisions = {}
      for (const [key, name] of [['chromium', 'chromium'], ['headlessShell', 'chromium-headless-shell'], ['ffmpeg', 'ffmpeg']]) {
        const entry = byName.get(name)
        if (entry === undefined) throw new Error(`browsers.json names no ${name} revision under ${cwd}`)
        revisions[key] = entry.revision
      }
      writeFileSync(markerPath, `${JSON.stringify({ playwrightVersion, revisions, installedAt: new Date().toISOString() }, null, 2)}\n`)
    }
    return { installed: true, reused: false }
  }, { ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(pollMs === undefined ? {} : { pollMs }), isAlive })
}

/**
 * Create the shared directory layout.
 * @param options - environment and optional browser preparation.
 * @returns the environment.
 */
export function initEnvironment({ environment, browser = false, install = installChromium, host } = {}) {
  for (const directory of [environment.sharedRoot, environment.npmCache, environment.pnpmStore, environment.browsersPath, environment.dshHome]) {
    mkdirSync(directory, { recursive: true })
  }
  if (browser) {
    const localPackage = existsSync(join(environment.worktree, 'node_modules', 'playwright-core', 'browsers.json'))
    prepareChromium({
      browsersPath: environment.browsersPath,
      install,
      cwd: environment.worktree,
      host,
      requireMarker: localPackage,
      writeMarker: localPackage,
    })
  }
  return environment
}

/**
 * Check the environment without writing anything.
 * @param options - environment, inherited env and spawn seam.
 * @returns `{ ok, checks, errors, lock }`.
 */
export function checkEnvironment({ environment, env = process.env, spawn = spawnSync } = {}) {
  const checks = []
  const errors = []
  const requireDirectory = (label, directory) => {
    const exists = existsSync(directory) && statSync(directory).isDirectory()
    checks.push({ name: label, ok: exists, path: directory })
    if (!exists) errors.push(`${label} is missing at ${directory}; run \`node scripts/worktree-env.mjs init\``)
  }
  requireDirectory('shared root', environment.sharedRoot)
  requireDirectory('npm cache', environment.npmCache)
  requireDirectory('pnpm store', environment.pnpmStore)
  requireDirectory('browser directory', environment.browsersPath)
  requireDirectory('DSH home', environment.dshHome)
  const browser = findBrowserExecutable(environment.browsersPath)
  checks.push({ name: 'chromium executable', ok: browser !== undefined, path: browser })
  if (browser === undefined) errors.push(`no Chromium executable under ${environment.browsersPath}; run \`node scripts/worktree-env.mjs init --browser\``)
  if (env.DSH_HOME !== undefined && env.DSH_HOME !== '' && resolve(env.DSH_HOME) !== resolve(environment.dshHome)) {
    errors.push(`inherited DSH_HOME ${env.DSH_HOME} differs from the computed worktree home ${environment.dshHome}`)
  }
  const pnpm = spawn('pnpm', ['--version'], { encoding: 'utf8' })
  const pnpmVersion = pnpm.status === 0 ? pnpm.stdout.trim() : undefined
  checks.push({ name: 'pnpm', ok: pnpmVersion !== undefined, version: pnpmVersion })
  if (pnpmVersion === undefined) errors.push('pnpm is not available on PATH')
  const lock = inspectInstallLock(environment.installLock)
  checks.push({ name: 'install lock', ok: true, held: lock.held, state: lock.state, owner: lock.owner })
  return { ok: errors.length === 0, checks, errors, lock, environment }
}

/**
 * Parse one CLI action.
 * @param argv - process arguments.
 * @returns `{ action, browser, help }`.
 */
export function parseArgs(argv) {
  let action = 'print'
  let browser = false
  let help = false
  for (const arg of argv) {
    if (arg === '--help') help = true
    else if (arg === '--browser') browser = true
    else if (['print', 'json', 'check', 'init'].includes(arg)) action = arg
    else throw new Error(`unknown worktree-env option: ${arg}`)
  }
  return { action, browser, help }
}

const USAGE = `Usage: node scripts/worktree-env.mjs <print|json|check|init> [--browser]

print   print POSIX shell exports for the current worktree
json    print the resolved environment as JSON
check   diagnose the shared caches, browser and DSH home without writing
init    create the shared directories; --browser also installs Chromium under the lock
`

/** Entry point. */
function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(USAGE)
    return
  }
  const environment = resolveEnvironment()
  if (options.action === 'print') {
    process.stdout.write(`${renderPrint(environment)}\n`)
    return
  }
  if (options.action === 'json') {
    process.stdout.write(renderJson(environment))
    return
  }
  if (options.action === 'init') {
    initEnvironment({ environment, browser: options.browser })
    process.stdout.write(`worktree-env: initialized ${environment.sharedRoot}${options.browser ? ' and Chromium' : ''}\n`)
    return
  }
  const result = checkEnvironment({ environment })
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  if (!result.ok) process.exitCode = 1
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    main()
  } catch (error) {
    process.stderr.write(`worktree-env: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
