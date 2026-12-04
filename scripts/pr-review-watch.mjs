#!/usr/bin/env node
/**
 * Poll open pull requests, prepare a detached PR worktree, render the apply-review
 * report and publish it as a comment.
 *
 * The script never calls the plugin review tools and never executes PR code. A
 * DSH session runs `openspec_review`; this command supplies the deterministic
 * GitHub/git work around it.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

import { isTransientGhFailure } from './gh-retry.mjs'
import {
  GhDeadlineError,
  fetchBase,
  ghCounters,
  ghProbe,
  ghRead as ghReadCommand,
  ghWrite as ghWriteCommand,
  resetGhCounters,
  resolveGhConfig,
} from './gh-exec.mjs'

/** Cache directory under the main worktree. */
export const CACHE_DIRECTORY = join('.cache', 'pr-review')
/** State file name. */
export const STATE_FILE = 'state.json'
/** Run lock directory name. */
export const RUN_LOCK = 'run.lock'
/** Worktree directory name. */
export const WORKTREE_DIRECTORY = 'worktrees'
/** Report directory name. */
export const REPORT_DIRECTORY = 'reports'
/** Local owner state file name. */
export const LOCAL_STATE_FILE = 'local-prs.json'
/** Baseline review configuration file name under the cache directory. */
export const BASELINE_REVIEW_CONFIG = 'reviews.json'
/** Local owner phases. */
export const LOCAL_PHASES = ['published', 'merged', 'retargeted', 'landed', 'pushed', 'landed-offline', 'failed']
/** Cross-session landing lock directory name. */
export const LANDING_LOCK_DIRECTORY = 'landing.lock'
/** Age after which a landing lock is reported stale. */
export const LANDING_LOCK_TTL_MINUTES = 120
/** The offline route when GitHub or the origin remote is unreachable. */
export const OFFLINE_LAND_COMMAND = 'run npm run test:lab -- --mock-only, then openspec_apply_worktree action=land with approvedBy "user", archive, record the offline land with node scripts/offline-land.mjs record --change <change> --land <sha> --apply (or pr-local-land finish --phase landed-offline when a local entry exists), and stop at local main without a push; run node scripts/push-landed.mjs --push --offline when GitHub returns; the matching record is removed'
/** Marker pattern for a trusted report comment in the current format. */
const MARKER_PATTERN = /<!-- pr-review: pr=(\d+) head=([0-9a-f]{7,40}) round=(\d+) format=2 -->/u
/** Comment format recorded in the watch state. */
export const CURRENT_COMMENT_FORMAT = 2
/** Active change path pattern. */
const ACTIVE_CHANGE_PATTERN = /^openspec\/changes\/([^/]+)\//u

/** A usage error, mapped to exit code 2. */
export class UsageError extends Error {
  /** @param message - diagnostic. */
  constructor(message) {
    super(message)
    this.name = 'UsageError'
  }
}

/** Run a command and return its result; a deadline kill is reported as such. */
function capture(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...(options.timeoutMs === undefined ? {} : { timeout: options.timeoutMs }),
  })
  const deadline = result.error?.code === 'ETIMEDOUT'
    || (result.status === null && result.signal !== null && result.signal !== undefined)
  if (deadline) throw new GhDeadlineError(command, args, options.timeoutMs ?? 0)
  if (result.error) throw result.error
  if (result.status !== 0 && options.allowFailure !== true) {
    const detail = String(result.stderr ?? '').trim() || String(result.stdout ?? '').trim()
    throw new Error(`${command} ${args.join(' ')} failed${detail === '' ? '' : `: ${detail}`}`)
  }
  return result
}

/** Git text helper, optionally under a deadline. */
function gitText(cwd, args, allowFailure = false, timeoutMs = undefined) {
  const result = capture('git', ['-C', cwd, ...args], { allowFailure, timeoutMs })
  if (result.status !== 0) return undefined
  return result.stdout.trim()
}

/** Gh read helper; a missing gh binary or a failed read is reported as undefined. */
function ghText(args, options = {}) {
  try {
    return ghReadCommand(args, { cwd: options.cwd, allowFailure: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

/** Gh read helper that throws with stderr, under the read retry policy. */
function ghRead(args, options = {}) {
  return ghReadCommand(args, { cwd: options.cwd })
}

/** Gh write helper; a single attempt under the deadline, undefined when it fails. */
function ghWriteText(args, options = {}) {
  try {
    return ghWriteCommand(args, { cwd: options.cwd, allowFailure: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

/** Gh reachability probe; every failure is reported as unreachable. */
function ghProbeText(args, options = {}) {
  try {
    return ghProbe(args, { cwd: options.cwd })
  } catch {
    return undefined
  }
}

/** Maximum pull requests read in one batched state request. */
export const STATE_CHUNK_SIZE = 100

/**
 * Resolve the repository owner and name from the origin remote.
 * @param root - main worktree.
 * @returns `{ owner, name }`, or undefined when the remote does not name GitHub.
 */
export function repositorySlug(root) {
  let url
  try {
    url = gitText(root, ['remote', 'get-url', 'origin'], true)
  } catch {
    return undefined
  }
  if (url === undefined) return undefined
  const match = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/u.exec(url)
  return match === null ? undefined : { owner: match[1], name: match[2] }
}

/** Read one pull request's state through its own request. */
function readStateOnce({ root, gh, number }) {
  const text = gh(['pr', 'view', String(number), '--json', 'state'], { cwd: root })
  if (text === undefined) throw new Error(`gh pr view ${number} failed`)
  const state = JSON.parse(text)?.state
  if (typeof state !== 'string' || state === '') throw new Error(`gh pr view ${number} returned no state`)
  return state
}

/**
 * Read one batched state request and return the state of each resolved number.
 * @param options - root, gh runner, repository owner and name, and numbers.
 * @returns map from number to state; a number the response leaves out is absent.
 */
function readStateChunk({ root, gh, owner, name, numbers }) {
  const parts = numbers.map((number) => `p${number}:pullRequest(number:${number}){state}`)
  const query = `query{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${parts.join(' ')}}}`
  const text = gh(['api', 'graphql', '-f', `query=${query}`], { cwd: root })
  if (text === undefined) throw new Error('the batched state read returned nothing')
  const repository = JSON.parse(text)?.data?.repository
  if (repository === null || typeof repository !== 'object') {
    throw new Error('the batched state read returned no repository')
  }
  const states = new Map()
  for (const number of numbers) {
    const node = repository[`p${number}`]
    if (node === null || typeof node !== 'object' || typeof node.state !== 'string') continue
    states.set(number, node.state)
  }
  return states
}

/**
 * Read the state of every given pull request number in batched requests, resolving
 * a number the batch leaves out with its own read. A batch that fails for a reason
 * other than a transient network failure falls back to one read per number, and a
 * transient failure is reported.
 * @param options - root, numbers and gh runner.
 * @returns map from number to state.
 */
export function readPullRequestStates({ root = process.cwd(), numbers = [], gh = ghRead } = {}) {
  const wanted = [...new Set(numbers.map(Number))]
    .filter((number) => Number.isInteger(number) && number > 0)
    .sort((first, second) => first - second)
  const states = new Map()
  const readOne = (number) => states.set(number, readStateOnce({ root, gh, number }))
  const slug = wanted.length === 0 ? undefined : repositorySlug(root)
  if (slug === undefined) {
    for (const number of wanted) readOne(number)
    return states
  }
  for (let index = 0; index < wanted.length; index += STATE_CHUNK_SIZE) {
    const chunk = wanted.slice(index, index + STATE_CHUNK_SIZE)
    let chunkStates
    try {
      chunkStates = readStateChunk({ root, gh, ...slug, numbers: chunk })
    } catch (error) {
      if (isTransientGhFailure(error) || error instanceof GhDeadlineError) throw error
      for (const number of chunk) readOne(number)
      continue
    }
    for (const number of chunk) {
      const state = chunkStates.get(number)
      if (state === undefined) readOne(number)
      else states.set(number, state)
    }
  }
  return states
}

/**
 * Resolve the main worktree of the repository.
 * @param cwd - any directory in a checkout.
 * @returns absolute main worktree root.
 */
export function mainWorktree(cwd = process.cwd()) {
  const text = gitText(cwd, ['worktree', 'list', '--porcelain'])
  if (text === undefined) throw new Error(`cannot resolve the main worktree from ${cwd}`)
  const line = text.split('\n').find((entry) => entry.startsWith('worktree '))
  if (line === undefined) throw new Error(`git worktree list named no worktree for ${cwd}`)
  return line.slice('worktree '.length)
}

/**
 * Resolve the cache paths for a repository.
 * @param root - main worktree.
 * @returns paths.
 */
export function resolvePaths(root) {
  const cache = join(root, CACHE_DIRECTORY)
  return {
    root,
    cache,
    state: join(cache, STATE_FILE),
    lock: join(cache, RUN_LOCK),
    worktrees: join(cache, WORKTREE_DIRECTORY),
    reports: join(cache, REPORT_DIRECTORY),
    localState: join(cache, LOCAL_STATE_FILE),
    landingLock: join(cache, LANDING_LOCK_DIRECTORY),
    commonDir: gitText(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
  }
}

/** Read a JSON file, returning undefined when absent. */
function readJson(file) {
  if (!existsSync(file)) return undefined
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** Write a JSON file atomically. */
export function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`)
  renameSync(temporary, file)
}

/** Telemetry file name under the cache directory. */
export const TELEMETRY_FILE = 'runs.jsonl'
/** Telemetry lines retained by cleanup. */
export const TELEMETRY_MAX_LINES = 2000

/**
 * Record one run-lock command's duration, GitHub calls and outcome.
 * @param root - main worktree.
 * @param command - the command name.
 * @param work - the command body.
 * @returns the command result.
 */
export function withRunTelemetry(root, command, work) {
  const started = Date.now()
  resetGhCounters()
  let outcome = 'ok'
  try {
    return work()
  } catch (error) {
    outcome = 'failed'
    throw error
  } finally {
    const counters = ghCounters()
    const paths = resolvePaths(root)
    mkdirSync(paths.cache, { recursive: true })
    const line = {
      at: new Date().toISOString(),
      command,
      durationMs: Date.now() - started,
      ghCalls: counters.calls,
      transientFailures: counters.transientFailures,
      outcome,
    }
    appendFileSync(join(paths.cache, TELEMETRY_FILE), `${JSON.stringify(line)}\n`)
    if (command === 'state --cleanup') trimTelemetry(root)
  }
}

/**
 * Keep only the most recent telemetry lines.
 * @param root - main worktree.
 * @param limit - lines to keep.
 * @returns the number of retained lines.
 */
export function trimTelemetry(root, limit = TELEMETRY_MAX_LINES) {
  const file = join(resolvePaths(root).cache, TELEMETRY_FILE)
  if (!existsSync(file)) return 0
  const lines = readFileSync(file, 'utf8').split('\n').filter((line) => line !== '')
  if (lines.length <= limit) return lines.length
  const kept = lines.slice(-limit)
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(temporary, `${kept.join('\n')}\n`)
  renameSync(temporary, file)
  return kept.length
}

/**
 * Read the watch state.
 * @param root - main worktree.
 * @returns state object.
 */
export function loadState(root) {
  const paths = resolvePaths(root)
  let value
  try {
    value = readJson(paths.state)
  } catch (error) {
    throw new Error(`the PR review state at ${paths.state} is corrupt: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (value === undefined) return { schemaVersion: 1, prs: {} }
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || value.schemaVersion !== 1 || value.prs === null || typeof value.prs !== 'object' || Array.isArray(value.prs)) {
    throw new Error(`the PR review state at ${paths.state} is corrupt`)
  }
  return value
}

/**
 * Save the watch state atomically.
 * @param root - main worktree.
 * @param state - state object.
 */
export function saveState(root, state) {
  writeJsonAtomic(resolvePaths(root).state, state)
}

/**
 * Read the local owner state.
 * @param root - main worktree.
 * @returns state object.
 */
export function loadLocalState(root) {
  const paths = resolvePaths(root)
  let value
  try {
    value = readJson(paths.localState)
  } catch (error) {
    throw new Error(`the local PR state at ${paths.localState} is corrupt: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (value === undefined) return { schemaVersion: 1, prs: {} }
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || value.schemaVersion !== 1 || value.prs === null || typeof value.prs !== 'object' || Array.isArray(value.prs)) {
    throw new Error(`the local PR state at ${paths.localState} is corrupt`)
  }
  for (const [key, entry] of Object.entries(value.prs)) {
    validateLocalEntry(entry, key, paths.localState)
  }
  return value
}

/** Validate one local owner entry. */
function validateLocalEntry(entry, key, file) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`the local PR state at ${file} has an invalid entry ${key}`)
  }
  for (const field of ['change', 'branch', 'head', 'tree', 'record', 'ownerSession', 'phase']) {
    if (typeof entry[field] !== 'string' || entry[field].trim() === '') {
      throw new Error(`the local PR state at ${file} has an invalid ${field} for ${key}`)
    }
  }
  if (!LOCAL_PHASES.includes(entry.phase)) {
    throw new Error(`the local PR state at ${file} has an invalid phase for ${key}`)
  }
  if (!Number.isInteger(entry.number) || entry.number < 1) {
    throw new Error(`the local PR state at ${file} has an invalid number for ${key}`)
  }
  if (entry.publishedAt !== undefined && typeof entry.publishedAt !== 'string') {
    throw new Error(`the local PR state at ${file} has an invalid publishedAt for ${key}`)
  }
  if (entry.updatedAt !== undefined && typeof entry.updatedAt !== 'string') {
    throw new Error(`the local PR state at ${file} has an invalid updatedAt for ${key}`)
  }
}

/** Save the local owner state. */
export function saveLocalState(root, state) {
  writeJsonAtomic(resolvePaths(root).localState, state)
}

/** Return the local owner PR numbers. */
export function localPullRequestNumbers(root) {
  return new Set(Object.keys(loadLocalState(root).prs))
}

/**
 * Find the local owner entry for a change and branch.
 * @param root - main worktree.
 * @param options - change and optional branch.
 * @returns the matching entry, or undefined.
 */
export function findLocalEntry(root, { change, branch } = {}) {
  if (typeof change !== 'string' || change === '') return undefined
  for (const entry of Object.values(loadLocalState(root).prs)) {
    if (entry.change !== change) continue
    if (branch !== undefined && entry.branch !== branch) continue
    return entry
  }
  return undefined
}

/** Update one local owner entry. */
export function updateLocalEntry(root, number, patch) {
  const state = loadLocalState(root)
  const entry = state.prs[String(number)]
  if (entry === undefined) throw new Error(`PR #${number} has no local owner entry`)
  state.prs[String(number)] = { ...entry, ...patch, updatedAt: new Date().toISOString() }
  saveLocalState(root, state)
  return state.prs[String(number)]
}

/** Delete one local owner entry. */
export function deleteLocalEntry(root, number) {
  const state = loadLocalState(root)
  const entry = state.prs[String(number)]
  if (entry === undefined) return undefined
  delete state.prs[String(number)]
  saveLocalState(root, state)
  return entry
}

/**
 * Remove closed or completed local owner entries, retaining unfinished ones.
 * @param options - root, gh runner and an optional pre-read state map.
 * @returns removed and retained entries.
 */
export function cleanupLocalEntries({ root = process.cwd(), gh = ghRead, states = undefined } = {}) {
  const state = loadLocalState(root)
  const removed = []
  const retained = []
  for (const [key, entry] of Object.entries(state.prs)) {
    const number = Number(key)
    const prState = states === undefined ? readStateOnce({ root, gh, number }) : states.get(number)
    if (prState === undefined) throw new Error(`gh pr view ${key} failed`)
    const landed = entry.phase === 'landed' || entry.phase === 'landed-offline'
    const remove = entry.phase === 'pushed'
      || (prState === 'CLOSED' && !landed)
    if (remove) {
      delete state.prs[key]
      removed.push({ number: entry.number, change: entry.change, local: true, removed: true })
    } else if (prState !== 'OPEN') {
      retained.push({ number: entry.number, change: entry.change, phase: entry.phase, state: prState })
    }
  }
  saveLocalState(root, state)
  return { removed, retained }
}

/** Read the landing-lock owner without importing the lock CLI. */
export function readLandingLock(root = process.cwd(), now = Date.now()) {
  const file = join(resolvePaths(root).landingLock, 'owner.json')
  let value
  try {
    value = readJson(file)
  } catch (error) {
    throw new Error(`the landing lock at ${file} is corrupt: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (value === undefined) return { held: false }
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || typeof value.ownerSession !== 'string' || typeof value.token !== 'string'
    || !Number.isInteger(value.pr) || typeof value.at !== 'string' || Number.isNaN(Date.parse(value.at))) {
    throw new Error(`the landing lock at ${file} is corrupt`)
  }
  const ageMinutes = Math.max(0, Math.floor((now - Date.parse(value.at)) / 60000))
  return {
    held: true,
    ownerSession: value.ownerSession,
    token: value.token,
    pr: value.pr,
    at: value.at,
    ageMinutes,
    stale: !Number.isFinite(ageMinutes) || ageMinutes > LANDING_LOCK_TTL_MINUTES,
  }
}

/** List open landing phases from the landing state. */
const OPEN_LANDING_PHASES = new Set([
  'prepared', 'review-failed', 'reviewed', 'archive-pending', 'archive-failed', 'main-sync-failed', 'archived', 'push-pending', 'pushed',
])

/** Phases a run must not resume; they need a human decision. */
const TERMINAL_FAILURE_PHASES = new Set(['tree-mismatch', 'failed', 'blocked'])

/** Read every recorded landing, newest state included. */
function readLandings(root) {
  const file = join(resolvePaths(root).cache, 'landings.json')
  let value
  try {
    value = readJson(file)
  } catch {
    return []
  }
  if (value === null || typeof value !== 'object' || value.lands === null || typeof value.lands !== 'object') return []
  return Object.entries(value.lands)
    .map(([number, entry]) => ({ number: Number(number), phase: entry?.phase, mode: entry?.mode ?? null }))
}

/** Landings a run may still advance. */
function openLandings(root) {
  return readLandings(root).filter((entry) => OPEN_LANDING_PHASES.has(entry.phase))
}

/** Landings a run must report and leave alone. */
function terminalLandings(root) {
  return readLandings(root).filter((entry) => TERMINAL_FAILURE_PHASES.has(entry.phase))
}

/**
 * Read-only environment preflight.
 * @param options - root, gh and git runners.
 * @returns online, local-main, landing and lock facts.
 */
export function preflight({
  root = mainWorktree(),
  gh = ghProbeText,
  fetch = () => fetchBase(root),
  git = gitText,
} = {}) {
  const paths = resolvePaths(root)
  let login
  try {
    login = gh(['api', 'user', '--jq', '.login'])
  } catch {
    login = undefined
  }
  const online = login !== undefined
  let fetched = false
  if (online) {
    try {
      fetched = fetch() === true
    } catch {
      fetched = false
    }
  }
  const originMain = git(root, ['rev-parse', 'origin/main'])
  const main = git(root, ['rev-parse', 'main'])
  const ahead = originMain === undefined || main === undefined
    ? null
    : Number(git(root, ['rev-list', '--count', 'origin/main..main']) ?? '0')
  const behind = originMain === undefined || main === undefined
    ? null
    : Number(git(root, ['rev-list', '--count', 'main..origin/main']) ?? '0')
  const lock = readLandingLock(root)
  const landings = openLandings(root)
  const terminal = terminalLandings(root)
  let reason = null
  if (!online) reason = 'github-unreachable'
  else if (!fetched || originMain === undefined) reason = 'origin-unreachable'
  else if (ahead !== 0) reason = 'local-main-ahead'
  else if (lock.held && !lock.stale) reason = 'landing-lock-held'
  const offlineLand = !online || !fetched || originMain === undefined
  return {
    root,
    online,
    reason,
    offlineLand,
    command: offlineLand ? OFFLINE_LAND_COMMAND : null,
    localMain: { main: main ?? null, originMain: originMain ?? null, ahead, behind },
    lock,
    landings,
    terminal,
    paths: { localState: paths.localState, landingLock: paths.landingLock },
  }
}

/** Age after which a run lock without usable owner identity is reclaimed. */
export const RUN_LOCK_RECLAIM_MINUTES = 10

/**
 * Read the start time of a process.
 *
 * Linux exposes it as field 22 of `/proc/<pid>/stat`, parsed after the final
 * `)` so a command name containing spaces or parentheses cannot shift it. A
 * host without `/proc` reports it through `ps -o lstart=`; the line is read in
 * the C locale and in UTC, so its epoch does not depend on the host timezone.
 * Both values stay fixed for the life of the process and differ for a reused
 * PID, which is all the run lock compares; the value is opaque outside one
 * host.
 *
 * @param pid - process identifier.
 * @param options - stat reader and process-table runner, injected by tests.
 * @returns the start-time identity, or null when the host exposes none.
 */
export function processStartTime(pid, {
  readStat = () => readFileSync(`/proc/${pid}/stat`, 'utf8'),
  runPs = (args, options) => spawnSync('ps', args, { encoding: 'utf8', ...options }),
} = {}) {
  try {
    const text = readStat()
    const close = text.lastIndexOf(')')
    if (close >= 0) {
      const fields = text.slice(close + 1).trim().split(/\s+/u)
      if (/^\d+$/u.test(fields[19] ?? '')) return fields[19]
    }
  } catch (error) {
    // Only a host without /proc falls through to the process table; another
    // read failure returns no value so the age rule applies instead of mixing
    // the two value domains, which a later comparison cannot tell apart.
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') return null
  }
  try {
    const result = runPs(['-p', String(pid), '-o', 'lstart='], {
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    })
    if (result?.status !== 0 || typeof result.stdout !== 'string') return null
    const text = result.stdout.trim()
    if (text === '') return null
    const parsed = Date.parse(`${text} UTC`)
    return Number.isFinite(parsed) ? String(Math.floor(parsed / 1000)) : null
  } catch {
    return null
  }
}

/** Whether a process with this identifier exists. */
function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

/** Read the run-lock owner file, or undefined when absent or unreadable. */
export function runLockOwner(lock) {
  try {
    const value = readJson(join(lock, 'owner.json'))
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** The age of a run lock in milliseconds, from its owner timestamp or its mtime. */
export function runLockAgeMs(lock, owner, now = Date.now()) {
  if (typeof owner?.at === 'string') {
    const parsed = Date.parse(owner.at)
    if (!Number.isNaN(parsed)) return Math.max(0, now - parsed)
  }
  try {
    return Math.max(0, now - statSync(lock).mtimeMs)
  } catch {
    return 0
  }
}

/**
 * Whether a run lock may be reclaimed: its owner is gone or reused, or the lock
 * carries no usable owner identity and is older than the reclaim age.
 * @param owner - the owner file value, when readable.
 * @param ageMs - the lock age in milliseconds.
 * @param startTimeOf - start-time reader, injected by tests to cover a host
 *                      that exposes no start time while `/proc` and `ps` are
 *                      both readable locally.
 * @returns whether the lock is stale.
 */
export function isStaleRunLockOwner(owner, ageMs, { startTimeOf = processStartTime } = {}) {
  const pid = owner?.pid
  const reclaimAge = RUN_LOCK_RECLAIM_MINUTES * 60_000
  if (!Number.isInteger(pid) || pid < 1) return ageMs > reclaimAge
  if (!processAlive(pid)) return true
  const recorded = owner?.pidStart
  const current = startTimeOf(pid)
  if (typeof recorded === 'string' && current !== null) return recorded !== current
  return ageMs > reclaimAge
}

/**
 * Reclaim a run lock judged stale. The judgement is verified against the moved
 * owner before anything is deleted, so a reclaimer that judged an owner stale
 * cannot remove a lock another process acquired in the meantime.
 * @param lock - the lock directory.
 * @param judged - the owner observed when the lock was judged stale, or
 *                 undefined when the owner file was unreadable.
 * @returns whether this call reclaimed the lock.
 */
export function reclaimStaleRunLock(lock, judged) {
  const moved = `${lock}.reclaim-${process.pid}-${Date.now()}`
  try {
    renameSync(lock, moved)
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
  const movedOwner = runLockOwner(moved)
  const same = judged === undefined
    ? movedOwner === undefined
    : movedOwner !== undefined
      && movedOwner.pid === judged.pid
      && (movedOwner.pidStart ?? null) === (judged.pidStart ?? null)
      && (movedOwner.at ?? null) === (judged.at ?? null)
  if (!same) {
    try {
      if (!existsSync(lock)) renameSync(moved, lock)
    } catch {
      // A concurrent reclaimer owns the path; leave the moved directory alone.
    }
    return false
  }
  rmSync(moved, { recursive: true, force: true })
  process.stderr.write(`stale-lock-reclaimed pid=${String(judged?.pid ?? 'unknown')} at=${String(judged?.at ?? 'unknown')}\n`)
  return true
}

/**
 * Acquire the run lock, reclaiming a stale owner.
 * @param root - main worktree.
 * @returns the lock directory and the recorded owner.
 */
export function acquireRunLock(root) {
  const { lock } = resolvePaths(root)
  mkdirSync(dirname(lock), { recursive: true })
  const reclaimAge = RUN_LOCK_RECLAIM_MINUTES * 60_000
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      mkdirSync(lock)
      const owner = {
        pid: process.pid,
        pidStart: processStartTime(process.pid),
        at: new Date().toISOString(),
        command: process.argv.slice(2).join(' '),
      }
      writeJsonAtomic(join(lock, 'owner.json'), owner)
      return { lock, owner }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
    const owner = runLockOwner(lock)
    if (owner !== undefined && !isStaleRunLockOwner(owner, runLockAgeMs(lock, owner))) {
      throw new Error(`another PR review run holds ${lock} (pid ${String(owner.pid ?? 'unknown')}); inspect the owner and remove the stale lock`)
    }
    if (owner === undefined && runLockAgeMs(lock, undefined) <= reclaimAge) {
      throw new Error(`another PR review run holds ${lock}; the owner file is unreadable; inspect it and remove the stale lock`)
    }
    reclaimStaleRunLock(lock, owner)
  }
  throw new Error(`another PR review run holds ${lock}; inspect the owner and remove the stale lock`)
}

/**
 * Release the run lock only when its owner file names this process.
 * @param root - main worktree.
 * @returns whether the lock was removed.
 */
export function releaseRunLock(root) {
  const { lock } = resolvePaths(root)
  const owner = runLockOwner(lock)
  const ours = owner !== undefined
    && owner.pid === process.pid
    && (owner.pidStart ?? null) === (processStartTime(process.pid) ?? null)
  if (!ours) {
    process.stderr.write(`lock-release-skipped pid=${String(owner?.pid ?? 'unknown')}\n`)
    return false
  }
  const moved = `${lock}.release-${process.pid}-${Date.now()}`
  try {
    renameSync(lock, moved)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    process.stderr.write('lock-release-skipped pid=unknown\n')
    return false
  }
  const movedOwner = runLockOwner(moved)
  const stillOurs = movedOwner !== undefined
    && movedOwner.pid === owner.pid
    && (movedOwner.pidStart ?? null) === (owner.pidStart ?? null)
    && (movedOwner.at ?? null) === (owner.at ?? null)
  if (!stillOurs) {
    try {
      if (!existsSync(lock)) renameSync(moved, lock)
    } catch {
      // Another owner holds the path; leave the moved directory alone.
    }
    process.stderr.write(`lock-release-skipped pid=${String(movedOwner?.pid ?? 'unknown')}\n`)
    return false
  }
  rmSync(moved, { recursive: true, force: true })
  return true
}

/**
 * Run one command under the exclusive run lock.
 * @param root - main worktree.
 * @param work - callback.
 * @returns callback result.
 */
export function withRunLock(root, work) {
  acquireRunLock(root)
  try {
    return work()
  } finally {
    releaseRunLock(root)
  }
}

/**
 * Extract the active change names from a PR file list.
 * @param files - `[{ path }]`.
 * @returns distinct active change names.
 */
export function activeChangeNames(files) {
  const names = new Set()
  for (const file of Array.isArray(files) ? files : []) {
    const match = ACTIVE_CHANGE_PATTERN.exec(String(file?.path ?? ''))
    if (match !== null && match[1] !== 'archive') names.add(match[1])
  }
  return [...names]
}

/** The timestamp GitHub reports for a check run that has not started. */
const ZERO_TIMESTAMP = '0001-01-01T00:00:00Z'

/**
 * The identity a check entry is grouped by.
 * @param entry - one `statusCheckRollup` entry.
 * @returns the workflow and check key, or the status context key.
 */
function checkIdentity(entry) {
  const workflow = typeof entry?.workflowName === 'string' ? entry.workflowName : ''
  const name = typeof entry?.name === 'string'
    ? entry.name
    : typeof entry?.context === 'string'
      ? entry.context
      : ''
  return `${workflow}\u0000${name}`
}

/**
 * A check entry's usable start time: its `startedAt`, or a status context's `createdAt`.
 * @param entry - one `statusCheckRollup` entry.
 * @returns milliseconds since the epoch, or NaN when the entry has no usable start time.
 */
function checkStartedAt(entry) {
  const value = typeof entry?.startedAt === 'string' && entry.startedAt !== ''
    ? entry.startedAt
    : typeof entry?.createdAt === 'string'
      ? entry.createdAt
      : ''
  if (value === '' || value === ZERO_TIMESTAMP) return NaN
  const time = Date.parse(value)
  return Number.isFinite(time) && time > 0 ? time : NaN
}

/**
 * Whether one check entry succeeded.
 * @param entry - one `statusCheckRollup` entry.
 * @returns whether the entry's conclusion or state is successful.
 */
function checkSucceeded(entry) {
  return entry?.conclusion === 'SUCCESS' || entry?.state === 'SUCCESS'
}

/**
 * Whether every check's newest entry is successful and at least one check exists.
 *
 * Checks are grouped by workflow and name, or by status context. When every
 * entry of a group has a usable start time (a check run's `startedAt` or a
 * status context's `createdAt`), only the entries at the latest start time
 * decide the group; earlier entries are superseded. A group with any entry
 * without a usable start time requires every entry in it to succeed.
 *
 * @param rollup - `statusCheckRollup`.
 * @returns true only for a non-empty rollup with every newest check entry successful.
 */
export function checksGreen(rollup) {
  if (!Array.isArray(rollup) || rollup.length === 0) return false
  const groups = new Map()
  for (const entry of Array.isArray(rollup) ? rollup : []) {
    const key = checkIdentity(entry)
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [entry])
    else group.push(entry)
  }
  for (const group of groups.values()) {
    const times = group.map(checkStartedAt)
    if (times.some((time) => Number.isNaN(time))) {
      if (!group.every(checkSucceeded)) return false
      continue
    }
    const latest = Math.max(...times)
    const newest = group.filter((entry, index) => times[index] === latest)
    if (!newest.every(checkSucceeded)) return false
  }
  return true
}

/**
 * Whether a `pr` review round already covers one prepared head.
 *
 * The plugin keeps the `pr` entry record in the shared review store, and every
 * round names the tree it reviewed. A prepared head therefore has a round only
 * when the `pr` record carries one that reviewed the tree that head commits.
 * The `apply-review.json` record belongs to the local owner-managed apply
 * review and never describes a contributor `pr` round.
 *
 * @param root - main worktree.
 * @param change - active change name.
 * @param head - prepared head SHA.
 * @returns true when a recorded `pr` round reviewed the head's tree.
 */
export function hasReviewRound(root, change, head) {
  const commonDir = gitText(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'], true)
  if (commonDir === undefined) return false
  const directory = join(commonDir, 'openspec-flow', 'review')
  if (!existsSync(directory)) return false
  const names = readdirSync(directory)
  const local = `local#${change}`
  const name = names.includes(local) ? local : names.find((entry) => entry.split('@')[0].endsWith(`#${change}`))
  if (name === undefined) return false
  const recordFile = join(directory, name, 'pr-review.json')
  let record
  try {
    record = readJson(recordFile)
  } catch (error) {
    throw new Error(`the pr review record ${recordFile} for ${change} is unreadable: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (typeof record?.change === 'string' && record.change !== change) return false
  const rounds = [
    ...(Array.isArray(record?.rounds) ? record.rounds : []),
    ...(Array.isArray(record?.extraRounds) ? record.extraRounds : []),
  ]
  const tree = gitText(root, ['rev-parse', `${head}^{tree}`], true)
  return tree !== undefined && rounds.some((round) => round?.treeSha === tree || round?.objectHash === tree)
}

/**
 * Filter open PRs to review candidates.
 *
 * A prepared or failed head is re-emitted with `resume` set from the recorded
 * rounds, so a head nobody reviewed starts its first round. A commented head
 * is re-emitted with `resume: true` and no round lookup: its only remaining
 * work is publishing the report already written for it.
 *
 * @param prs - `gh pr list` result.
 * @param state - current state.
 * @param hasRound - whether a `pr` round covers a change and head; asked only for a prepared or failed head.
 * @returns candidate records.
 */
export function filterCandidates(prs, state, localNumbers = new Set(), hasRound = () => false) {
  const candidates = []
  const listed = Array.isArray(prs) ? prs : []
  for (const pr of listed) {
    if (pr?.isDraft === true) continue
    if (!checksGreen(pr?.statusCheckRollup)) continue
    const changes = activeChangeNames(pr?.files)
    if (changes.length !== 1) continue
    const number = Number(pr.number)
    if (!Number.isInteger(number) || number < 1) continue
    if (localNumbers.has(String(number))) continue
    const head = String(pr.headRefOid ?? '')
    if (head === '') continue
    const recorded = state?.prs?.[String(number)]
    if (recorded !== undefined && recorded.head === head) {
      if (recorded.status === 'commented' && recorded.commentFormat === CURRENT_COMMENT_FORMAT) continue
      const change = recorded.change ?? changes[0]
      const unpublished = recorded.status === 'prepared' || recorded.status === 'failed'
      candidates.push({
        number,
        head,
        baseRefOid: String(pr.baseRefOid ?? ''),
        baseRefName: String(pr.baseRefName ?? ''),
        change,
        worktree: recorded.worktree ?? null,
        status: recorded.status,
        resume: unpublished ? hasRound(change, head) : true,
      })
      continue
    }
    candidates.push({
      number,
      head,
      baseRefOid: String(pr.baseRefOid ?? ''),
      baseRefName: String(pr.baseRefName ?? ''),
      change: changes[0],
      worktree: null,
      status: 'new',
      resume: false,
    })
  }
  const labeled = new Set(listed
    .filter((pr) => Array.isArray(pr?.labels) && pr.labels.some((label) => label?.name === 'mergeable'))
    .map((pr) => Number(pr?.number)))
  candidates.sort((left, right) => Number(labeled.has(right.number)) - Number(labeled.has(left.number)))
  return candidates
}

/**
 * List review candidates from open PRs and report owner-managed local PRs.
 * @param options - root, gh runner, state, local numbers and the retry delay.
 * @returns `{ candidates, ownerManaged, fallback }`, where ownerManaged lists
 *          the open pull-request numbers recorded as local owner entries and
 *          fallback marks a result served by the scalar-list fallback read.
 */
export function pollPullRequests({
  root = process.cwd(),
  gh = ghRead,
  state = loadState(root),
  local = localPullRequestNumbers(root),
} = {}) {
  const readList = (fields) => {
    const text = gh(['pr', 'list', '--state', 'open', '--limit', '1000', '--json', fields])
    if (text === undefined) throw new Error('gh pr list failed')
    return JSON.parse(text)
  }
  const readDetail = (number) => {
    let text
    try {
      text = gh(['pr', 'view', String(number), '--json', 'files,statusCheckRollup'])
    } catch (error) {
      throw new Error(`gh pr view ${number} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (text === undefined) throw new Error(`gh pr view ${number} failed`)
    const detail = JSON.parse(text)
    return { files: detail.files, statusCheckRollup: detail.statusCheckRollup }
  }
  let fallback = false
  let prs
  try {
    prs = readList('number,headRefOid,baseRefOid,baseRefName,isDraft,statusCheckRollup,files,labels,updatedAt')
  } catch (error) {
    if (!isTransientGhFailure(error)) throw error
    fallback = true
    prs = readList('number,headRefOid,baseRefOid,baseRefName,isDraft,labels').map((row) => {
      const number = Number(row?.number)
      const recorded = state?.prs?.[String(number)]
      if (recorded !== undefined && recorded.head === row.headRefOid
        && recorded.status === 'commented' && recorded.commentFormat === CURRENT_COMMENT_FORMAT) return row
      return { ...row, ...readDetail(number) }
    })
  }
  const candidates = filterCandidates(prs, state, local, (change, head) => hasReviewRound(root, change, head))
  const ownerManaged = [...new Set((Array.isArray(prs) ? prs : [])
    .map((pr) => Number(pr?.number))
    .filter((number) => Number.isInteger(number) && number > 0 && local.has(String(number))))]
    .sort((left, right) => left - right)
  return { candidates, ownerManaged, fallback }
}

/**
 * Render the poll result for the command line.
 * @param result - `{ candidates, ownerManaged }`.
 * @returns one line per local and candidate pull request.
 */
export function pollText({ candidates, ownerManaged }) {
  const lines = (Array.isArray(ownerManaged) ? ownerManaged : [])
    .map((number) => `PR #${number} owner-managed (skipped)`)
  const list = Array.isArray(candidates) ? candidates : []
  lines.push(...list.map((candidate) => (
    `PR #${candidate.number} ${candidate.head.slice(0, 12)} ${candidate.change}${candidate.resume ? ' (resume)' : ''}`
  )))
  if (lines.length === 0) return 'no review candidates\n'
  return `${lines.join('\n')}\n`}

/** Run the gh JSON helper and parse the result. */
function ghJson(gh, args) {
  const text = gh(args)
  if (text === undefined) throw new Error(`gh ${args.join(' ')} failed`)
  return JSON.parse(text)
}

/**
 * Fetch a PR head and base, compute the merge base and prepare its worktree.
 * @param options - root, PR number, gh runner and git runner.
 * @returns prepared facts.
 */
export function preparePullRequest({ root = process.cwd(), number, gh = ghText, git = gitText } = {}) {
  if (!Number.isInteger(Number(number)) || Number(number) < 1) throw new UsageError('prepare needs a positive PR number')
  const n = Number(number)
  if (localPullRequestNumbers(root).has(String(n))) {
    throw new Error(`PR #${n} is owner-managed locally; use pr-local-land, not the review watch`)
  }
  const pr = ghJson(gh, [
    'pr', 'view', String(n), '--json',
    'number,state,isDraft,headRefOid,baseRefOid,baseRefName,statusCheckRollup,files',
  ])
  if (pr.state !== 'OPEN') throw new Error(`PR #${n} is ${String(pr.state).toLowerCase()}`)
  if (pr.isDraft === true) throw new Error(`PR #${n} is a draft`)
  if (!checksGreen(pr.statusCheckRollup)) throw new Error(`PR #${n} does not have a green CI rollup`)
  const changes = activeChangeNames(pr.files)
  if (changes.length !== 1) throw new Error(`PR #${n} must change exactly one active change; found ${changes.join(', ') || 'none'}`)
  const change = changes[0]
  const head = String(pr.headRefOid)
  const baseRefName = String(pr.baseRefName)
  if (head === '' || baseRefName === '') throw new Error(`PR #${n} has no head or base ref`)

  const paths = resolvePaths(root)
  if (paths.commonDir === undefined) throw new Error(`${root} is not a git repository`)
  const fetchTimeoutMs = resolveGhConfig().fetchTimeoutMs
  git(root, ['fetch', 'origin', `+pull/${n}/head:refs/pr-review/pr-${n}`], false, fetchTimeoutMs)
  git(root, ['fetch', 'origin', `+refs/heads/${baseRefName}:refs/pr-review/base-${n}`], false, fetchTimeoutMs)
  const fetchedHead = git(root, ['rev-parse', `refs/pr-review/pr-${n}`])
  const baseTip = git(root, ['rev-parse', `refs/pr-review/base-${n}`])
  const mergeBase = git(root, ['merge-base', baseTip, fetchedHead])
  if (fetchedHead !== head) throw new Error(`PR #${n} moved from ${head} to ${fetchedHead}; retry on the next poll`)
  if (mergeBase === undefined) throw new Error(`PR #${n} has no merge base`)

  const worktree = join(paths.worktrees, `pr-${n}`)
  mkdirSync(paths.worktrees, { recursive: true })
  if (existsSync(worktree)) {
    const status = git(worktree, ['status', '--porcelain'])
    if (status === undefined || status !== '') throw new Error(`the PR worktree ${worktree} is not clean`)
    git(worktree, ['checkout', '--detach', head])
  } else {
    try {
      git(root, ['worktree', 'add', '--detach', worktree, head])
    } catch (error) {
      throw new Error(`cannot create ${worktree}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const top = git(worktree, ['rev-parse', '--show-toplevel'])
  const common = git(worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (top === undefined || resolve(top) !== resolve(worktree)) throw new Error(`the PR worktree ${worktree} does not resolve to itself`)
  if (common === undefined || resolve(common) !== resolve(paths.commonDir)) {
    throw new Error(`the PR worktree ${worktree} does not share the repository git directory`)
  }
  if (!existsSync(join(worktree, 'openspec', 'changes', change, '.openspec.yaml'))) {
    throw new Error(`PR #${n} does not contain the change ${change}`)
  }

  // The review parameters must come from the baseline main configuration, never
  // from the pull-request head: the reviewer count and limits protect main.
  const baselineSource = join(root, 'openspec', 'reviews.json')
  if (!existsSync(baselineSource)) {
    throw new Error(`${root} has no openspec/reviews.json; the pull-request review needs the baseline review configuration`)
  }
  let baseline
  try {
    baseline = JSON.parse(readFileSync(baselineSource, 'utf8'))
  } catch (error) {
    throw new Error(`${baselineSource} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  const prProfileName = baseline?.reviews?.pr
  if (typeof prProfileName !== 'string' || prProfileName === '') {
    throw new Error(`${baselineSource} has no reviews.pr entry; the pull-request review needs an independent tree profile at reviews.pr`)
  }
  const prProfile = baseline?.profiles?.[prProfileName]
  if (prProfile === undefined) {
    throw new Error(`${baselineSource} reviews.pr names "${prProfileName}", which profiles does not declare`)
  }
  if (prProfile.object !== 'tree') {
    throw new Error(`${baselineSource} reviews.pr must name a tree profile, but "${prProfileName}" declares "${String(prProfile.object)}"`)
  }
  if (prProfile.reviewers !== 1) {
    throw new Error(`${baselineSource} reviews.pr must name a profile with reviewers: 1, but "${prProfileName}" declares ${String(prProfile.reviewers)}`)
  }
  if (prProfile.enabled !== true) {
    throw new Error(`${baselineSource} reviews.pr profile "${prProfileName}" must be enabled`)
  }
  mkdirSync(paths.cache, { recursive: true })
  const reviewConfig = join(paths.cache, BASELINE_REVIEW_CONFIG)
  writeFileSync(reviewConfig, `${JSON.stringify({
    ...baseline,
    pipeline: { ...(baseline.pipeline ?? {}), beforeArchive: 'pr' },
  }, null, 2)}\n`)

  const state = loadState(root)
  const previous = state.prs[String(n)] ?? {}
  state.prs[String(n)] = {
    number: n,
    head,
    base: mergeBase,
    baseTip,
    change,
    worktree,
    reviewConfig,
    round: previous.round ?? 0,
    status: 'prepared',
    error: null,
    commentId: previous.commentId ?? null,
    ...(previous.commentFormat === undefined ? {} : { commentFormat: previous.commentFormat }),
    ...(previous.findingNumbers === undefined ? {} : { findingNumbers: { ...previous.findingNumbers } }),
    ...(Number.isInteger(previous.nextFindingNumber) ? { nextFindingNumber: previous.nextFindingNumber } : {}),
    ...(previous.ownerReview === undefined ? {} : { ownerReview: previous.ownerReview }),
    updatedAt: new Date().toISOString(),
  }
  saveState(root, state)
  return { number: n, head, base: mergeBase, baseTip, change, worktree, reviewConfig }
}

/** Escape a Markdown table cell. */
function cell(value) {
  return String(value ?? '').replaceAll('|', '\\|').replace(/\r?\n/gu, ' ')
}

/** A plain object, or undefined. */
function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

/**
 * Assign and return one PR-level finding number.
 * @param entry - watch state entry.
 * @param id - internal finding id.
 * @returns `F<n>`.
 */
export function findingNumber(entry, id) {
  const key = typeof id === 'string' ? id.trim() : ''
  if (key === '') return 'F?'
  if (plainObject(entry.findingNumbers) === undefined) entry.findingNumbers = {}
  if (!Number.isInteger(entry.nextFindingNumber) || entry.nextFindingNumber < 1) entry.nextFindingNumber = 1
  if (!Number.isInteger(entry.findingNumbers[key])) {
    entry.findingNumbers[key] = entry.nextFindingNumber
    entry.nextFindingNumber += 1
  }
  return `F${entry.findingNumbers[key]}`
}

/** Replace internal finding ids in one text with their F numbers. */
function mapFindingIds(text, number) {
  return String(text ?? '').replace(/\b(?:R\d+-\d+|E\d+-\d+)\b/gu, (id) => number(id))
}

/**
 * Read the PR change's recorded findings from the shared review root.
 * @param root - main worktree.
 * @param change - change name.
 * @returns `{ findings, unavailable }`.
 */
export function readPrReviewRecord(root, change) {
  const paths = resolvePaths(root)
  if (typeof paths.commonDir !== 'string' || paths.commonDir === '') {
    return { findings: undefined, unavailable: true }
  }
  const base = join(paths.commonDir, 'openspec-flow', 'review')
  const primary = join(base, `local#${change}`, 'pr-review.json')
  let file
  if (existsSync(primary)) {
    file = primary
  } else if (existsSync(base)) {
    let entries
    try {
      entries = readdirSync(base, { withFileTypes: true })
    } catch {
      return { findings: undefined, unavailable: true }
    }
    const matches = entries.filter((entry) => entry.isDirectory() && entry.name.endsWith(`#${change}`))
    if (matches.length === 1) {
      const candidate = join(base, matches[0].name, 'pr-review.json')
      if (existsSync(candidate)) file = candidate
    }
  }
  if (file === undefined) return { findings: undefined, unavailable: true }
  let record
  try {
    record = plainObject(readJson(file))
  } catch {
    return { findings: undefined, unavailable: true }
  }
  if (record === undefined || !Array.isArray(record.findings)) {
    return { findings: undefined, unavailable: true }
  }
  return { findings: record.findings, unavailable: false }
}

/**
 * Render one review handoff as a PR comment.
 * @param handoff - full `openspec_review action=report` result or a legacy report.
 * @param facts - `{ number, head, round, findings?, numberOf?, stateUnavailable? }`.
 * @returns Markdown.
 */
export function renderReport(handoff, facts = {}) {
  const full = plainObject(handoff?.report)
  const report = full ?? plainObject(handoff) ?? {}
  const ready = full !== undefined && handoff.ready === true
  const readyKnown = full !== undefined && handoff.ready !== undefined
  const reasons = full !== undefined && Array.isArray(handoff.reasons)
    ? handoff.reasons.filter((reason) => typeof reason === 'string' && reason.trim() !== '')
    : []
  const findings = Array.isArray(facts.findings)
    ? facts.findings
    : (Array.isArray(report.findings) ? report.findings : [])
  const verifications = Array.isArray(report.verifications) ? report.verifications : []
  const outOfScope = Array.isArray(report.outOfScope) ? report.outOfScope : []
  const residualRisks = Array.isArray(report.residualRisks) ? report.residualRisks : []
  const localNumbers = new Map()
  const number = typeof facts.numberOf === 'function'
    ? facts.numberOf
    : (id) => {
      const key = String(id ?? '')
      if (!localNumbers.has(key)) localNumbers.set(key, localNumbers.size + 1)
      return `F${localNumbers.get(key)}`
    }
  const lines = [
    `## Apply review — PR #${facts.number}, round ${facts.round}, head ${facts.head.slice(0, 12)}`,
    '',
    `**Review result:** ${ready ? 'passed' : 'not passed'}`,
  ]
  if (!readyKnown) {
    lines.push('', 'No readiness result was recorded in the handoff; the review is reported as not passed.')
  } else if (!ready && reasons.length > 0) {
    lines.push('', '### Reasons', '')
    for (const reason of reasons) lines.push(`- ${cell(mapFindingIds(reason, number))}`)
  }
  lines.push('', String(report.summary ?? ''), '', '### Findings', '')
  if (findings.length === 0) {
    lines.push('No findings.')
  } else {
    if (facts.stateUnavailable === true) {
      lines.push('Full finding state is unavailable; the table reflects the handoff report only.', '')
    }
    lines.push('| id | location | problem | suggestion | state |', '| --- | --- | --- | --- | --- |')
    for (const finding of findings) {
      const state = finding.state ?? finding.status ?? 'open'
      lines.push(`| ${cell(number(finding.id))} | ${cell(finding.location)} | ${cell(finding.problem)} | ${cell(finding.suggestion)} | ${cell(state)} |`)
    }
  }
  lines.push('', '### Verifications', '')
  if (verifications.length === 0) {
    lines.push('None.')
  } else {
    for (const verification of verifications) {
      lines.push(`- ${cell(number(verification.id))}: ${cell(verification.status)} — ${cell(verification.evidence)}`)
    }
  }
  if (outOfScope.length > 0) {
    lines.push('', '### Out of scope', '')
    for (const item of outOfScope) lines.push(`- ${cell(mapFindingIds(item, number))}`)
  }
  if (residualRisks.length > 0) {
    lines.push('', '### Residual risks', '')
    for (const item of residualRisks) lines.push(`- ${cell(mapFindingIds(item, number))}`)
  }
  lines.push('', marker(facts.number, facts.head, facts.round))
  return `${lines.join('\n')}\n`
}

/**
 * Build a trusted marker in the current comment format.
 * @param number - PR number.
 * @param head - head SHA.
 * @param round - round.
 * @returns marker text.
 */
export function marker(number, head, round) {
  return `<!-- pr-review: pr=${number} head=${head} round=${round} format=2 -->`
}

/**
 * Find a current-format trusted marker in PR comments.
 * @param comments - `gh pr view --json comments` comments.
 * @param login - authenticated GitHub login.
 * @param number - PR number.
 * @param head - head SHA.
 * @returns true when a current-format trusted marker exists.
 */
export function hasTrustedMarker(comments, login, number, head) {
  return (Array.isArray(comments) ? comments : []).some((comment) => {
    if (comment?.author?.login !== login) return false
    const match = MARKER_PATTERN.exec(String(comment?.body ?? ''))
    return match !== null && Number(match[1]) === Number(number) && match[2] === head
  })
}

/**
 * Whether a comment is a trusted pass for the PR head.
 * @param comments - `gh pr view --json comments` comments.
 * @param login - authenticated GitHub login.
 * @param number - PR number.
 * @param head - head SHA.
 * @returns true when the latest trusted marker for the head is a pass.
 */
export function trustedPass(comments, login, number, head) {
  const matching = (Array.isArray(comments) ? comments : []).filter((comment) => {
    if (comment?.author?.login !== login) return false
    const match = MARKER_PATTERN.exec(String(comment?.body ?? ''))
    return match !== null && Number(match[1]) === Number(number) && match[2] === head
  })
  if (matching.length === 0) return false
  const latest = matching.at(-1)
  return /\*\*Review result:\*\*\s*passed\b/iu.test(String(latest?.body ?? ''))
}

/**
 * Read a handoff file bound to a PR head.
 *
 * The full shape carries `report` plus the plugin's `ready` and `reasons`; the
 * legacy shape is the bare report object. A missing readiness result is a
 * legacy handoff and renders `not passed`.
 * @param file - report path.
 * @param number - PR number.
 * @param head - PR head.
 * @returns `{ report, ready, readyKnown, reasons, round, legacy }`.
 */
export function readReport(file, number, head) {
  if (!existsSync(file)) throw new Error(`the report ${file} does not exist`)
  const value = plainObject(readJson(file))
  if (value === undefined) throw new Error(`the report ${file} is not an object`)
  const full = plainObject(value.report)
  const report = full ?? value
  const reportHead = value.head ?? report.head
  if (reportHead !== undefined && String(reportHead) !== head) {
    throw new Error(`the report ${file} names head ${String(reportHead)}, not ${head}`)
  }
  if (full !== undefined && value.ready !== undefined && typeof value.ready !== 'boolean') {
    throw new Error(`the report ${file} ready must be a boolean`)
  }
  if (full !== undefined && value.reasons !== undefined) {
    if (!Array.isArray(value.reasons)) throw new Error(`the report ${file} reasons must be an array`)
    for (const reason of value.reasons) {
      if (typeof reason !== 'string' || reason.trim() === '') {
        throw new Error(`the report ${file} reasons must be non-empty strings`)
      }
    }
  }
  const base = file.split(/[\\/]/u).pop()
  if (base !== `pr-${number}-${head}.json`) {
    throw new Error(`the report ${file} must be named pr-${number}-${head}.json`)
  }
  const round = Number.isInteger(value.round)
    ? value.round
    : (Number.isInteger(report.round) ? report.round : undefined)
  return {
    report,
    ready: full !== undefined && value.ready === true,
    readyKnown: full !== undefined && value.ready !== undefined,
    reasons: full !== undefined && Array.isArray(value.reasons) ? value.reasons : [],
    round,
    legacy: full === undefined || value.ready === undefined,
  }
}

/**
 * Publish or dry-run one report comment.
 * @param options - root, PR number, report path, apply flag, gh runner.
 * @returns `{ published, marker, dryRun }`.
 */
export function publishComment({
  root = process.cwd(),
  number,
  reportPath,
  apply = false,
  gh = ghText,
  ghWrite = ghWriteText,
} = {}) {
  const n = Number(number)
  if (localPullRequestNumbers(root).has(String(n))) {
    throw new Error(`PR #${n} is owner-managed locally; the watch does not review or comment on it`)
  }
  const state = loadState(root)
  const entry = state.prs[String(number)]
  if (entry === undefined) throw new Error(`PR #${number} has no watch state; run prepare first`)
  const handoff = readReport(reportPath, Number(number), entry.head)
  const round = Number.isInteger(handoff.round) ? handoff.round : Number(entry.round ?? 0) + 1
  const record = readPrReviewRecord(root, entry.change)
  const display = []
  const seen = new Set()
  const numberFor = (id) => findingNumber(entry, id)
  for (const finding of record.findings ?? []) {
    numberFor(finding.id)
    display.push({
      id: finding.id,
      location: finding.location,
      problem: finding.problem,
      suggestion: finding.suggestion,
      state: finding.status ?? 'open',
    })
    seen.add(finding.id)
  }
  for (const finding of Array.isArray(handoff.report.findings) ? handoff.report.findings : []) {
    if (seen.has(finding.id)) continue
    numberFor(finding.id)
    display.push({ ...finding, state: 'unavailable' })
    seen.add(finding.id)
  }
  for (const verification of Array.isArray(handoff.report.verifications) ? handoff.report.verifications : []) {
    if (seen.has(verification.id)) continue
    numberFor(verification.id)
    display.push({ id: verification.id, location: '', problem: '', suggestion: '', state: 'unavailable' })
    seen.add(verification.id)
  }
  for (const reason of handoff.reasons) {
    for (const match of String(reason).matchAll(/\b(?:R\d+-\d+|E\d+-\d+)\b/gu)) numberFor(match[0])
  }
  const stateUnavailable = record.unavailable === true || record.findings === undefined
  const text = renderReport(handoff, {
    number: Number(number),
    head: entry.head,
    round,
    findings: display,
    numberOf: numberFor,
    stateUnavailable,
  })
  if (!apply) return { published: false, marker: marker(Number(number), entry.head, round), dryRun: true, text }

  try {
    const login = gh(['api', 'user', '--jq', '.login'])
    if (login === undefined || login === '') throw new Error('gh is not authenticated; cannot verify comment authors')
    const comments = ghJson(gh, ['pr', 'view', String(number), '--json', 'comments']).comments
    if (hasTrustedMarker(comments, login, Number(number), entry.head)) {
      entry.round = round
      entry.status = 'commented'
      entry.commentFormat = CURRENT_COMMENT_FORMAT
      entry.error = null
      entry.updatedAt = new Date().toISOString()
      state.prs[String(number)] = entry
      saveState(root, state)
      return { published: false, marker: marker(Number(number), entry.head, round), dryRun: false, already: true }
    }
    const temp = join(resolvePaths(root).cache, `.comment-${number}-${process.pid}.md`)
    writeFileSync(temp, text)
    try {
      const result = ghWrite(['pr', 'comment', String(number), '--body-file', temp])
      if (result === undefined) throw new Error(`gh pr comment on #${number} failed`)
      entry.round = round
      entry.status = 'commented'
      entry.commentFormat = CURRENT_COMMENT_FORMAT
      entry.error = null
      entry.commentId = result
      entry.updatedAt = new Date().toISOString()
      state.prs[String(number)] = entry
      saveState(root, state)
      return { published: true, marker: marker(Number(number), entry.head, round), dryRun: false, comment: result }
    } finally {
      rmSync(temp, { force: true })
    }
  } catch (error) {
    state.prs[String(number)] = {
      ...entry,
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
      updatedAt: new Date().toISOString(),
    }
    saveState(root, state)
    throw error
  }
}

/**
 * Record a failed review attempt without marking the head as published.
 * @param options - root, PR number and error text.
 * @returns the updated state entry.
 */
export function markFailed({ root = process.cwd(), number, error }) {
  const state = loadState(root)
  const key = String(number)
  const entry = state.prs[key]
  if (entry === undefined) throw new Error(`PR #${number} has no watch state; run prepare first`)
  state.prs[key] = {
    ...entry,
    status: 'failed',
    error: typeof error === 'string' && error !== '' ? error : 'the review step failed',
    updatedAt: new Date().toISOString(),
  }
  saveState(root, state)
  return state.prs[key]
}

/** Remove one apply state entry that names a worktree. */
function removeApplyState(root, change, worktree) {
  const paths = resolvePaths(root)
  const directory = join(paths.commonDir, 'openspec-flow', 'apply')
  if (!existsSync(directory)) return undefined
  let match
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.json')) continue
    const file = join(directory, name)
    const value = readJson(file)
    if (value?.change !== change) continue
    if (typeof value.worktree !== 'string' || resolve(value.worktree) !== resolve(worktree)) {
      throw new Error(`the apply state ${file} names ${String(value.worktree)}, not ${worktree}`)
    }
    match = file
  }
  if (match !== undefined) rmSync(match, { force: true })
  return match
}

/** Remove one PR checkout and its refs. */
function removeWorktree(root, number, worktree) {
  if (existsSync(worktree)) {
    const result = capture('git', ['-C', root, 'worktree', 'remove', '--force', worktree], { allowFailure: true })
    if (result.status !== 0) throw new Error(`cannot remove ${worktree}: ${String(result.stderr).trim()}`)
  }
  gitText(root, ['update-ref', '-d', `refs/pr-review/pr-${number}`], true)
  gitText(root, ['update-ref', '-d', `refs/pr-review/base-${number}`], true)
}

/**
 * Remove a tracked PR's checkout and matching apply state.
 * @param options - root, PR number, change and worktree.
 * @returns removed paths.
 */
export function forgetPullRequest({ root = process.cwd(), number, change, worktree } = {}) {
  const n = Number(number)
  if (!Number.isInteger(n) || n < 1 || typeof change !== 'string' || change === '') {
    throw new Error('forget needs a PR number and change')
  }
  const path = worktree ?? join(resolvePaths(root).worktrees, `pr-${n}`)
  const stateFile = removeApplyState(root, change, path)
  removeWorktree(root, n, path)
  const state = loadState(root)
  if (state.prs[String(n)] !== undefined) {
    delete state.prs[String(n)]
    saveState(root, state)
  }
  return { number: n, change, worktree: path, applyState: stateFile ?? null }
}

/**
 * Determine whether a tracked PR is closed or merged and remove it if so.
 * @param options - root, gh runner.
 * @returns cleanup results.
 */
export function cleanupClosedPullRequests({ root = process.cwd(), gh = ghRead } = {}) {
  const state = loadState(root)
  const local = loadLocalState(root)
  const numbers = [
    ...Object.keys(state.prs).map(Number),
    ...Object.keys(local.prs).map(Number),
  ]
  const states = readPullRequestStates({ root, numbers, gh })
  const cleaned = []
  for (const [key, entry] of Object.entries(state.prs)) {
    const prState = states.get(Number(key))
    if (prState === undefined) throw new Error(`gh pr view ${key} failed`)
    if (prState === 'OPEN') continue
    // A recorded ownerReview head means the advisory label is still on the pull
    // request: keep the entry so the next reconcile retries the removal, but the
    // checkout and apply state go now; reconcile rebuilds its work from the entry.
    if (entry.ownerReview !== undefined) {
      cleaned.push(retainTrackedPullRequest({
        root,
        number: entry.number,
        change: entry.change,
        worktree: entry.worktree,
      }))
      continue
    }
    cleaned.push(forgetPullRequest({ root, number: entry.number, change: entry.change, worktree: entry.worktree }))
  }
  const localResult = cleanupLocalEntries({ root, gh, states })
  trimTelemetry(root)
  return [
    ...cleaned,
    ...localResult.removed,
    ...localResult.retained.map((entry) => ({ ...entry, local: true, retained: true })),
  ]
}

/**
 * Remove a retained PR's checkout and apply state, keeping its watch entry.
 *
 * The entry alone is what the next reconcile reads to retry a failed label
 * removal, so the checkout and the apply state are not kept for it.
 * @param options - root, number, change, worktree.
 * @returns cleanup result flagged as retained.
 */
export function retainTrackedPullRequest({ root = process.cwd(), number, change, worktree } = {}) {
  const n = Number(number)
  if (!Number.isInteger(n) || n < 1 || typeof change !== 'string' || change === '') {
    throw new Error('retain needs a PR number and change')
  }
  const path = worktree ?? join(resolvePaths(root).worktrees, `pr-${n}`)
  const stateFile = removeApplyState(root, change, path)
  removeWorktree(root, n, path)
  return { number: n, change, worktree: path, applyState: stateFile ?? null, retained: true }
}

/**
 * Read the state and optionally forget one change.
 * @param options - root, change, forget flag.
 * @returns state or cleanup result.
 */
export function stateCommand({ root = process.cwd(), change, forget = false } = {}) {
  if (!forget) return loadState(root)
  const state = loadState(root)
  const entries = Object.values(state.prs).filter((entry) => entry.change === change)
  const local = loadLocalState(root)
  const localEntries = Object.values(local.prs).filter((entry) => entry.change === change)
  if (entries.length === 0 && localEntries.length === 0) throw new Error(`no tracked PR changes ${change}`)
  const results = entries.map((entry) => forgetPullRequest({
    root,
    number: entry.number,
    change: entry.change,
    worktree: entry.worktree,
  }))
  for (const entry of localEntries) {
    delete local.prs[String(entry.number)]
    results.push({ number: entry.number, change: entry.change, local: true, removed: true })
  }
  if (localEntries.length > 0) saveLocalState(root, local)
  return results.length === 1 ? results[0] : results
}

/** Render usage. */
export function usage() {
  return [
    'usage: node scripts/pr-review-watch.mjs <command>',
    '',
    'commands:',
    '  poll [--json]                       list review candidates',
    '  preflight [--json]                  report GitHub, main and landing-lock readiness',
    '  prepare <n> [--json]                prepare a PR worktree',
    '  comment <n> --report <path> [--apply]  render or publish a report',
    '  state [--json] [--cleanup] [--forget <change>] [--fail <n> --error <text>]',
    '',
    'The default comment command is a dry run; --apply publishes to GitHub.',
  ].join('\n')
}

/** Parse one command line. */
export function parseArgs(argv) {
  const args = [...argv]
  const command = args.shift()
  if (command === undefined || command === '--help' || command === '-h') return { command: 'help' }
  if (!['poll', 'prepare', 'comment', 'state', 'preflight'].includes(command)) throw new UsageError(`unknown command '${command}'`)
  const options = { command, json: false, apply: false, cleanup: false, report: undefined, change: undefined, fail: undefined, error: undefined }
  const positional = []
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index]
    if (value === '--json') options.json = true
    else if (value === '--apply') options.apply = true
    else if (value === '--cleanup') options.cleanup = true
    else if (value === '--report' || value === '--forget' || value === '--fail' || value === '--error') {
      const next = args[index + 1]
      if (next === undefined || next === '' || next.startsWith('--')) throw new UsageError(`${value} needs a value`)
      if (value === '--report') options.report = next
      else if (value === '--forget') options.change = next
      else if (value === '--fail') options.fail = next
      else options.error = next
      index += 1
    } else if (value.startsWith('--')) throw new UsageError(`unknown argument '${value}'`)
    else positional.push(value)
  }
  if ((command === 'prepare' || command === 'comment') && positional.length !== 1) {
    throw new UsageError(`${command} needs one PR number`)
  }
  if (command === 'preflight' && positional.length !== 0) {
    throw new UsageError('preflight takes no positional argument')
  }
  if (positional.length > 1) throw new UsageError('unexpected positional arguments')
  options.number = positional[0] === undefined ? undefined : Number(positional[0])
  if (options.number !== undefined && (!Number.isInteger(options.number) || options.number < 1)) {
    throw new UsageError('the PR number must be a positive integer')
  }
  return options
}

/** CLI entry. */
export function main(argv = process.argv.slice(2), write = (text) => process.stdout.write(text)) {
  try {
    const options = parseArgs(argv)
    if (options.command === 'help') {
      write(`${usage()}\n`)
      return 0
    }
    const root = mainWorktree()
    if (options.command === 'preflight') {
      const result = preflight({ root })
      write(options.json ? `${JSON.stringify(result, null, 2)}\n` : `${result.reason ?? 'ready'}\n`)
      return 0
    }
    if (options.command === 'state') {
      if (options.cleanup || options.change !== undefined || options.fail !== undefined) {
        const label = options.fail !== undefined
          ? 'state --fail'
          : options.cleanup ? 'state --cleanup' : 'state --forget'
        const result = withRunTelemetry(root, label, () => withRunLock(root, () => {
          if (options.fail !== undefined) {
            const number = Number(options.fail)
            if (!Number.isInteger(number) || number < 1) throw new UsageError('--fail needs a positive PR number')
            return markFailed({ root, number, error: options.error })
          }
          return options.cleanup
            ? cleanupClosedPullRequests({ root })
            : stateCommand({ root, change: options.change, forget: true })
        }))
        write(`${JSON.stringify(result, null, 2)}\n`)
        return 0
      }
      const state = loadState(root)
      write(options.json ? `${JSON.stringify(state, null, 2)}\n` : `${JSON.stringify(state.prs, null, 2)}\n`)
      return 0
    }
    const result = withRunTelemetry(root, options.command, () => withRunLock(root, () => {
      if (options.command === 'poll') return pollPullRequests({ root })
      if (options.command === 'prepare') return preparePullRequest({ root, number: options.number })
      if (options.report === undefined) throw new UsageError('comment needs --report <path>')
      return publishComment({ root, number: options.number, reportPath: options.report, apply: options.apply })
    }))
    if (options.command === 'comment' && !options.apply) {
      write(result.text)
      return 0
    }
    if (!options.json) {
      if (options.command === 'poll') {
        write(pollText(result))
        return 0
      }
      if (options.command === 'prepare') {
        write(`prepared PR #${result.number} at ${result.worktree}\n`)
        return 0
      }
      if (options.command === 'comment') {
        write(result.already
          ? `PR #${options.number} already has a comment for this head\n`
          : `published PR #${options.number}\n`)
        return 0
      }
    }
    write(`${JSON.stringify(result, null, 2)}\n`)
    return 0
  } catch (error) {
    write(`${error instanceof Error ? error.message : String(error)}\n`)
    return error instanceof UsageError ? 2 : 1
  }
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main()
}
