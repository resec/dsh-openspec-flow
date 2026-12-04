#!/usr/bin/env node
/**
 * Land a reviewed pull request: update a behind same-repository branch through
 * GitHub's update-branch API, require the head to contain the latest main,
 * create the landing branch at the head, let the session review it, merge with
 * `gh pr merge --rebase`, verify the merged tree, and hand the archive/push
 * phases back to the session.
 *
 * The script performs git and GitHub work only. It never calls the plugin
 * review or archive tools; the scheduled DSH session owns those calls.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

import {
  activeChangeNames,
  checksGreen,
  forgetPullRequest,
  loadLocalState,
  loadState,
  localPullRequestNumbers,
  mainWorktree,
  resolvePaths,
  trustedPass,
  UsageError,
  withRunLock,
  withRunTelemetry,
} from './pr-review-watch.mjs'
import { readLockOwner, releaseLock } from './pr-review-lock.mjs'
import { isTransientGhFailure } from './gh-retry.mjs'
import { filterUnrelatedChangeStatus } from '../lib/review/store.js'
import { statusLinePath } from '../lib/status-paths.js'
import { ghPoll, ghRead, ghWrite } from './gh-exec.mjs'

export { trustedPass }

/** Landing label required for authorization. */
export const LANDING_LABEL = 'mergeable'
/** GitHub's ceiling on one `gh pr list` page; the documented entry bound. */
export const PR_LIST_LIMIT = 1000
/** Phase recorded when the final review cannot be resumed. */
export const REVIEW_FAILED_PHASE = 'review-failed'
/** Phase recorded when GitHub merged the pull request but local main is not synced. */
export const MAIN_SYNC_FAILED_PHASE = 'main-sync-failed'
/** Landing state file. */
export const LANDINGS_FILE = 'landings.json'
/** Landing manifest directory. */
export const MANIFEST_DIRECTORY = 'landings'
/** Local landing branch prefix. */
export const LANDING_BRANCH_PREFIX = 'pr-land/'
/** Suffix of the landing checkout directory under the worktree directory. */
export const LANDING_WORKTREE_SUFFIX = '-land'
/**
 * Phases that keep a landing open or awaiting a retry.
 * `pushed` is deliberately absent: main is already pushed and only the cleanup
 * of `finish` remains, so a failed cleanup must not block another landing.
 */
export const OPEN_PHASES = new Set(['prepared', REVIEW_FAILED_PHASE, 'reviewed', 'archive-pending', 'archive-failed', MAIN_SYNC_FAILED_PHASE, 'archived', 'push-pending'])
/** Phases that may be forgotten by the operator. */
const TERMINAL_PHASES = new Set(['pushed', 'failed', 'blocked', 'tree-mismatch'])
/** Pre-merge phases that may be abandoned without losing merged work; a merged landing never is. */
const ABANDONABLE_PHASES = new Set(['prepared', REVIEW_FAILED_PHASE, 'reviewed', 'blocked', 'failed', 'tree-mismatch'])

/** A usage error, mapped to exit code 2. */
export class LandUsageError extends UsageError {
  /** @param message - diagnostic. */
  constructor(message) {
    super(message)
    this.name = 'LandUsageError'
  }
}

/** Run a command and return its stdout, throwing on a non-zero exit. */
function capture(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = String(result.stderr ?? '').trim() || String(result.stdout ?? '').trim()
    throw new Error(`${command} ${args.join(' ')} failed${detail === '' ? '' : `: ${detail}`}`)
  }
  return result.stdout
}

/** Git helper that trims stdout. */
function git(cwd, args) {
  return capture('git', ['-C', cwd, ...args]).trim()
}

/** Read the raw `git status --porcelain` output. */
function gitStatusPorcelain(cwd) {
  return capture('git', ['-C', cwd, 'status', '--porcelain'])
}

/** Git helper that returns undefined instead of throwing. */
function gitMaybe(cwd, args) {
  const result = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.error || result.status !== 0) return undefined
  return result.stdout.trim()
}

/** Whether `ancestor` is reachable from `descendant`. */
function isAncestor(root, ancestor, descendant) {
  return gitMaybe(root, ['merge-base', '--is-ancestor', ancestor, descendant]) !== undefined
}

/** Whether one `gh` invocation mutates GitHub. */
export function isGhWrite(args) {
  if (args[0] === 'pr' && args[1] === 'merge') return true
  return args[0] === 'api' && args.includes('--method')
}

/** Whether one `gh` invocation is the single-shot head poll after an update. */
export function isHeadPoll(args) {
  return args[0] === 'pr' && args[1] === 'view' && args[3] === '--json' && args[4] === 'headRefOid'
}

/**
 * Gh helper returning text; throws with stderr on failure. Reads retry under
 * the shared policy, writes and the head poll stay single-shot.
 */
function gh(args, cwd) {
  if (isGhWrite(args)) return ghWrite(args, { cwd })
  if (isHeadPoll(args)) return ghPoll(args, { cwd })
  return ghRead(args, { cwd })
}

/** Read one JSON file, returning undefined when absent. */
function readJson(file) {
  if (!existsSync(file)) return undefined
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** Write a JSON file atomically. */
function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`)
  renameSync(temporary, file)
}

/** Resolve landing paths under the watch cache. */
export function landPaths(root) {
  const paths = resolvePaths(root)
  return {
    ...paths,
    landings: join(paths.cache, LANDINGS_FILE),
    manifests: join(paths.cache, MANIFEST_DIRECTORY),
  }
}

/** Read the landing state. */
export function loadLandings(root) {
  const file = landPaths(root).landings
  const value = readJson(file)
  if (value === undefined) return { schemaVersion: 1, lands: {} }
  if (value === null || typeof value !== 'object' || Array.isArray(value) || typeof value.lands !== 'object' || value.lands === null) {
    throw new Error(`the landing state ${file} is not valid`)
  }
  return value
}

/** Save the landing state atomically. */
export function saveLandings(root, state) {
  writeJson(landPaths(root).landings, state)
}

/** Resolve one PR number and reject bad input. */
function requireNumber(number) {
  const n = Number(number)
  if (!Number.isInteger(n) || n < 1) throw new LandUsageError('the PR number must be a positive integer')
  return n
}

/** Read the current pull request through gh. */
export function readPullRequest({ root, number, gh: ghRunner = gh } = {}) {
  const n = requireNumber(number)
  const text = ghRunner([
    'pr', 'view', String(n), '--json',
    'number,state,isDraft,headRefOid,baseRefOid,baseRefName,isCrossRepository,headRefName,statusCheckRollup,files,labels,mergeable,mergeStateStatus,comments',
  ], root)
  return JSON.parse(text)
}

/** Whether a label named mergeable is present. */
export function hasLandingLabel(pr) {
  return (Array.isArray(pr?.labels) ? pr.labels : [])
    .some((label) => String(label?.name ?? label) === LANDING_LABEL)
}

/** Read the authenticated gh login. */
function ghLogin(ghRunner, root) {
  return ghRunner(['api', 'user', '--jq', '.login'], root)
}

/**
 * Refuse a landing command while another session holds the landing lock.
 *
 * A contributor landing run may hold the lock itself: when `session` matches
 * the recorded owner, the command proceeds. A supplied token must match.
 * @returns the lock owner, or undefined when free.
 */
export function assertLandingLockFree(root, { session, token } = {}) {
  if (typeof session === 'string' && session !== '') {
    for (const entry of Object.values(loadLocalState(root).prs)) {
      if (entry.ownerSession === session) {
        throw new Error(`session ${session} owns local PR #${entry.number}; contributor landing commands cannot use a local owner session`)
      }
    }
  }
  const owner = readLockOwner(root)
  if (owner === undefined) return undefined
  if (typeof session === 'string' && session !== '' && owner.ownerSession === session) {
    if (typeof token === 'string' && token !== '' && token !== owner.token) {
      throw new Error(`the landing lock token does not match the token recorded for session ${session}`)
    }
    return owner
  }
  throw new Error(`the landing lock belongs to another session (${owner.ownerSession}, PR #${owner.pr}); wait for that owner to release it; force-release only a stale lock`)
}

/** Refuse a contributor landing for an owner-managed local PR. */
export function assertNotLocal(root, number) {
  const n = Number(number)
  if (localPullRequestNumbers(root).has(String(n))) {
    throw new Error(`PR #${n} is owner-managed locally; use pr-local-land, not the contributor landing commands`)
  }
}

/** Verify the main worktree is on main. */
function assertOnMain(root) {
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch !== 'main') throw new Error(`landing must run from main, not ${branch}`)
}

/** The repository-relative directory of one active change. */
function changeDirectory(change) {
  return `openspec/changes/${change}`
}

/** Refuse a name that cannot be one safe path segment. */
function assertSafeSegment(name) {
  if (typeof name !== 'string' || name === '' || name === '.' || name === '..'
    || name.includes('/') || name.includes('\\')) {
    throw new Error(`'${String(name)}' is not a safe path segment`)
  }
}

/** Verify the main worktree is clean apart from other changes' planning files. */
function assertLandingReady(root, change) {
  assertOnMain(root)
  const staged = git(root, ['diff', '--cached', '--no-renames', '--name-only'])
  if (staged !== '') throw new Error(`landing needs an empty index; commit or unstage these changes first:\n${staged}`)
  const dirt = filterUnrelatedChangeStatus(gitStatusPorcelain(root), changeDirectory(change))
  if (dirt.length > 0) throw new Error(`landing needs a clean main worktree:\n${dirt.join('\n')}`)
}

/**
 * Refuse a new landing while local main carries commits the remote main does not.
 *
 * The remote main is read through `refs/remotes/origin/main`: a local branch
 * named `origin/main` would otherwise stand in for the fetched remote.
 */
function assertLocalMainNotAhead(root) {
  gitMaybe(root, ['fetch', 'origin', 'main'])
  const main = gitMaybe(root, ['rev-parse', 'main'])
  const originMain = gitMaybe(root, ['rev-parse', 'refs/remotes/origin/main'])
  if (main === undefined || originMain === undefined) return
  const ahead = gitMaybe(root, ['rev-list', '--count', 'refs/remotes/origin/main..main'])
  if (ahead !== undefined && Number(ahead) > 0) {
    throw new Error(`local main leads origin/main by ${ahead} commit(s); run node scripts/push-landed.mjs --push (or --push --offline for a recorded offline land) before landing another pull request`)
  }
}

/** Evaluate the landing gates for one pull request without checking main. */
function evaluateLanding({ root, number, gh: ghRunner = gh, state = loadState(root), login }) {
  const n = requireNumber(number)
  assertNotLocal(root, n)
  const pr = readPullRequest({ root, number: n, gh: ghRunner })
  const entry = state.prs?.[String(n)]
  const change = activeChangeNames(pr.files)
  if (pr.state !== 'OPEN') throw new Error(`PR #${n} is ${String(pr.state).toLowerCase()}`)
  if (pr.isDraft === true) throw new Error(`PR #${n} is a draft`)
  if (String(pr.baseRefName ?? '') !== 'main') throw new Error(`PR #${n} targets ${String(pr.baseRefName)}, not main`)
  if (change.length !== 1) throw new Error(`PR #${n} must change exactly one active change; found ${change.join(', ') || 'none'}`)
  if (!hasLandingLabel(pr)) throw new Error(`PR #${n} has no ${LANDING_LABEL} label`)
  if (pr.mergeable !== 'MERGEABLE') throw new Error(`PR #${n} is not mergeable: ${String(pr.mergeable)}`)
  if (['DIRTY', 'CONFLICTING', 'BLOCKED'].includes(String(pr.mergeStateStatus))) {
    throw new Error(`PR #${n} merge state is ${String(pr.mergeStateStatus)}`)
  }
  if (!checksGreen(pr.statusCheckRollup)) throw new Error(`PR #${n} does not have a green CI rollup`)
  if (entry === undefined) throw new Error(`PR #${n} has no watch state; review it first`)
  if (entry.head !== pr.headRefOid) throw new Error(`PR #${n} head moved from ${entry.head} to ${pr.headRefOid}`)
  if (entry.status !== 'commented') throw new Error(`PR #${n} watch state is ${entry.status}, not commented`)
  const reviewerLogin = login ?? ghLogin(ghRunner, root)
  if (!trustedPass(pr.comments, reviewerLogin, n, pr.headRefOid)) {
    throw new Error(`PR #${n} has no trusted pass review for ${pr.headRefOid}`)
  }
  return {
    number: n,
    change: change[0],
    head: pr.headRefOid,
    baseRefName: pr.baseRefName,
    baseRefOid: pr.baseRefOid,
    behind: String(pr.mergeStateStatus) === 'BEHIND',
    sameRepository: pr.isCrossRepository !== true,
  }
}

/**
 * Whether the fetched main commit is an ancestor of the given revision.
 *
 * The tracking ref is named in full so a same-named local branch cannot make a
 * behind head look up to date.
 */
function headContainsMain(root, revision) {
  const result = spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', 'refs/remotes/origin/main', revision], { encoding: 'utf8' })
  return result.status === 0
}

/** The guidance for a head that does not contain the fetched main. */
function latestMainMessage(number, sameRepository) {
  return sameRepository
    ? `PR #${number} is behind origin/main; run sync ${number}`
    : `PR #${number} is behind origin/main; the author must update the branch`
}

/** Fetch origin/main and require the pull-request head to contain it. */
function assertLatestMain(root, plan) {
  git(root, ['fetch', 'origin', 'main'])
  if (gitMaybe(root, ['cat-file', '-e', plan.head]) === undefined) {
    git(root, ['fetch', 'origin', `+pull/${plan.number}/head:refs/pr-review/pr-${plan.number}`])
  }
  if (!headContainsMain(root, plan.head)) throw new Error(latestMainMessage(plan.number, plan.sameRepository))
}

/** Evaluate all landing gates. */
function planLandingChecked({ root, number, gh: ghRunner, checkAhead, session, token }) {
  assertOnMain(root)
  assertLandingLockFree(root, { session, token })
  const plan = evaluateLanding({ root, number, gh: ghRunner })
  assertLandingReady(root, plan.change)
  if (checkAhead) assertLocalMainNotAhead(root)
  assertLatestMain(root, plan)
  return plan
}

/**
 * Refusal reason for a recorded landing outside the open phases. Every such
 * phase is a stopped landing, so the reason names the phase, the recorded error
 * and the action that clears it instead of letting the run prepare it again.
 */
function stoppedLandingReason(n, entry) {
  const error = String(entry.error ?? '').trim()
  const detail = error === '' ? '' : `: ${error}`
  if (entry.phase === 'blocked') {
    return `PR #${n} landing is blocked${detail}; resolve the conflict and run prepare ${n} --apply again, or remove the ${LANDING_LABEL} label to give up`
  }
  if (entry.phase === 'tree-mismatch') {
    return `PR #${n} landing is tree-mismatch${detail}; review the merged tree, then clear it with state --forget ${n} --apply`
  }
  if (entry.phase === 'pushed') {
    return `PR #${n} landing is pushed${detail}; finish it with finish ${n} --apply, which retries the cleanup without pushing again, or clear a record whose pushed head is gone with state --forget ${n} --apply`
  }
  return `PR #${n} landing is ${String(entry.phase)}${detail}; inspect it with state and clear it with abandon ${n} --apply`
}

export function planLanding({ root = mainWorktree(), number, gh: ghRunner = gh, session, token } = {}) {
  return planLandingChecked({ root, number, gh: ghRunner, checkAhead: true, session, token })
}

/** List landing candidates without writing watch or landing state. */
export function listLandingCandidates({ root = mainWorktree(), gh: ghRunner = gh } = {}) {
  try {
    assertOnMain(root)
    const dirt = filterUnrelatedChangeStatus(gitStatusPorcelain(root), '')
    if (dirt.length > 0) throw new Error(`landing needs a clean main worktree:\n${dirt.join('\n')}`)
    assertLandingLockFree(root)
    assertLocalMainNotAhead(root)
  } catch (error) {
    return { candidates: [], refused: [], blocked: error instanceof Error ? error.message : String(error) }
  }
  const listed = JSON.parse(ghRunner([
    'pr', 'list',
    '--state', 'open',
    '--label', LANDING_LABEL,
    '--limit', String(PR_LIST_LIMIT),
    '--json', 'number,labels',
  ], root))
  const entries = Array.isArray(listed) ? listed : []
  const lands = loadLandings(root)
  const state = loadState(root)
  const login = ghLogin(ghRunner, root)
  const candidates = []
  const refused = []
  for (const item of entries) {
    const n = Number(item?.number)
    if (!Number.isInteger(n) || n < 1) continue
    const own = lands.lands?.[String(n)]
    if (own?.phase === REVIEW_FAILED_PHASE) {
      const reasons = [`PR #${n} landing is ${REVIEW_FAILED_PHASE}: ${String(own.error ?? 'no error recorded')}`]
      if (!hasLandingLabel(item)) {
        reasons.push(`it also has no ${LANDING_LABEL} label; run abandon ${n} --apply to clear the landing`)
      }
      refused.push({ number: n, reason: reasons.join('; ') })
      continue
    }
    if (!hasLandingLabel(item)) {
      refused.push({ number: n, reason: `PR #${n} has no ${LANDING_LABEL} label` })
      continue
    }
    if (own !== undefined && OPEN_PHASES.has(own.phase)) {
      refused.push({ number: n, reason: `PR #${n} is already landing in phase ${own.phase}` })
      continue
    }
    if (own !== undefined) {
      refused.push({ number: n, reason: stoppedLandingReason(n, own) })
      continue
    }
    try {
      const plan = evaluateLanding({ root, number: n, gh: ghRunner, state, login })
      assertSingleLanding(lands, n)
      if (plan.behind && !plan.sameRepository) {
        refused.push({ number: n, reason: `PR #${n} is behind main; the author must update the branch` })
        continue
      }
      candidates.push({
        number: plan.number,
        head: plan.head,
        change: plan.change,
        base: plan.baseRefName,
        behind: plan.behind,
        sameRepository: plan.sameRepository,
        syncable: plan.behind && plan.sameRepository,
      })
    } catch (error) {
      refused.push({ number: n, reason: error instanceof Error ? error.message : String(error) })
    }
  }
  const result = { candidates, refused }
  if (entries.length >= PR_LIST_LIMIT) result.truncated = truncationNote(LANDING_LABEL, entries.length)
  return result
}

/** Report a listing that may have hidden older labeled pull requests. */
function truncationNote(label, count) {
  return `gh pr list returned ${count} open pull requests labeled ${label}, the ${PR_LIST_LIMIT}-entry limit; older labeled pull requests may be missing`
}

/** Record a failed final review without removing the landing checkout. */
export function failLanding({ root = mainWorktree(), number, error, apply = false } = {}) {
  const n = requireNumber(number)
  const text = String(error ?? '').trim()
  if (text === '') throw new LandUsageError('state --fail needs a non-empty --error')
  const lands = loadLandings(root)
  const entry = lands.lands[String(n)]
  if (entry === undefined) throw new Error(`PR #${n} has no landing state`)
  if (entry.phase !== 'prepared' && entry.phase !== REVIEW_FAILED_PHASE) {
    throw new Error(`PR #${n} landing phase is ${entry.phase}; only a prepared landing can record a review failure`)
  }
  if (!apply) return { dryRun: true, entry }
  entry.phase = REVIEW_FAILED_PHASE
  entry.error = text
  entry.updatedAt = new Date().toISOString()
  saveLandings(root, lands)
  return entry
}

/** Resolve the landing checkout of one pull request. */
function landingWorktree(root, number) {
  return join(landPaths(root).worktrees, `pr-${number}${LANDING_WORKTREE_SUFFIX}`)
}

/** Whether the landing entry owns the checkout it names. */
function ownsLandingWorktree(root, entry) {
  return entry.worktree === landingWorktree(root, entry.number)
}

/** Delete the landing branch, tolerating a branch that is already gone. */
function deleteLandingBranch(root, entry) {
  const branch = String(entry.landingBranch ?? '')
  if (branch === '') return
  if (gitMaybe(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]) === undefined) return
  try {
    git(root, ['branch', '-D', branch])
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    throw new Error(`failed to delete the landing branch ${branch}: ${text}`)
  }
}

/** Remove a landing checkout and branch, leaving a shared watch checkout in place. */
function removeLandingCheckout(root, entry) {
  const checkout = String(entry.worktree ?? '')
  if (ownsLandingWorktree(root, entry)) {
    if (existsSync(checkout)) spawnSync('git', ['-C', root, 'worktree', 'remove', '--force', checkout], { encoding: 'utf8' })
  } else if (existsSync(checkout)) {
    const status = gitMaybe(checkout, ['status', '--porcelain'])
    if (status === undefined) {
      throw new Error(`the previous landing checkout ${checkout} is not a readable git checkout; remove it by hand and retry`)
    }
    if (status !== '') {
      throw new Error(`the previous landing checkout ${checkout} has local changes; clean it and retry`)
    }
    git(checkout, ['switch', '--detach'])
  }
  deleteLandingBranch(root, entry)
}

/** Reject a second unfinished landing. */
export function assertSingleLanding(lands, number) {
  const n = String(number)
  for (const [key, entry] of Object.entries(lands.lands ?? {})) {
    if (key === n) continue
    if (OPEN_PHASES.has(entry?.phase)) throw new Error(`PR #${key} is already landing in phase ${entry.phase}`)
  }
}

/** Prepare the local landing branch and state. */
export function prepareLanding({ root = mainWorktree(), number, gh: ghRunner = gh, apply = false, session, token } = {}) {
  const n = requireNumber(number)
  const plan = planLanding({ root, number: n, gh: ghRunner, session, token })
  if (!apply) return { dryRun: true, ...plan }
  const lands = loadLandings(root)
  assertSingleLanding(lands, n)
  const paths = landPaths(root)
  const worktree = landingWorktree(root, n)
  const existing = lands.lands[String(n)]
  if (existing !== undefined) {
    if (['archive-pending', 'archive-failed', MAIN_SYNC_FAILED_PHASE, 'archived', 'push-pending', 'pushed'].includes(existing.phase)) {
      throw new Error(`PR #${n} is already past the merge phase (${existing.phase}); finish or inspect it`)
    }
    if (existing.worktree === worktree && existing.prHead === plan.head && (existing.phase === 'prepared' || existing.phase === 'reviewed')) {
      return existing
    }
    removeLandingCheckout(root, existing)
    delete lands.lands[String(n)]
    saveLandings(root, lands)
  }
  git(root, ['fetch', 'origin', `+pull/${n}/head:refs/pr-review/pr-${n}`])
  git(root, ['fetch', 'origin', 'main'])
  const fetched = git(root, ['rev-parse', `refs/pr-review/pr-${n}`])
  if (fetched !== plan.head) throw new Error(`PR #${n} moved from ${plan.head} to ${fetched}; retry`)
  if (!headContainsMain(root, fetched)) throw new Error(latestMainMessage(n, plan.sameRepository))
  mkdirSync(paths.worktrees, { recursive: true })
  if (existsSync(worktree)) {
    if (gitMaybe(worktree, ['status', '--porcelain']) !== '') throw new Error(`the PR worktree ${worktree} is not clean`)
    git(worktree, ['switch', '--detach', plan.head])
  } else {
    git(root, ['worktree', 'add', '--detach', worktree, plan.head])
  }
  const branch = `${LANDING_BRANCH_PREFIX}${n}`
  git(worktree, ['switch', '-C', branch, plan.head])
  const preMergeMain = git(root, ['rev-parse', 'refs/remotes/origin/main'])
  const landingHead = gitMaybe(worktree, ['rev-parse', 'HEAD'])
  if (landingHead === undefined) throw new Error(`PR #${n} landing branch has no head`)
  const entry = {
    number: n,
    change: plan.change,
    prHead: plan.head,
    preMergeMain,
    landingBranch: branch,
    worktree,
    landingHead,
    reviewedTree: null,
    mergedHead: null,
    archiveCommit: null,
    pushedHead: null,
    merged: false,
    phase: 'prepared',
    error: null,
    attempts: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  lands.lands[String(n)] = entry
  saveLandings(root, lands)
  return entry
}

/** Block synchronously for a poll interval. */
function sleepSync(milliseconds) {
  if (milliseconds > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

/** Update a behind same-repository branch through GitHub's update-branch API. */
export function syncLanding({
  root = mainWorktree(),
  number,
  gh: ghRunner = gh,
  apply = false,
  pollAttempts = 60,
  pollIntervalMs = 1000,
  sleep = sleepSync,
  session,
  token,
} = {}) {
  const n = requireNumber(number)
  assertLandingLockFree(root, { session, token })
  assertNotLocal(root, n)
  assertOnMain(root)
  assertLocalMainNotAhead(root)
  const pr = readPullRequest({ root, number: n, gh: ghRunner })
  if (pr.state !== 'OPEN') throw new Error(`PR #${n} is ${String(pr.state).toLowerCase()}`)
  if (pr.isDraft === true) throw new Error(`PR #${n} is a draft`)
  if (String(pr.baseRefName ?? '') !== 'main') throw new Error(`PR #${n} targets ${String(pr.baseRefName)}, not main`)
  const change = activeChangeNames(pr.files)
  if (change.length !== 1) throw new Error(`PR #${n} must change exactly one active change; found ${change.join(', ') || 'none'}`)
  if (!hasLandingLabel(pr)) throw new Error(`PR #${n} has no ${LANDING_LABEL} label`)
  if (pr.isCrossRepository === true) throw new Error(`PR #${n} is cross-repository; the author must update the branch`)
  if (pr.mergeable !== 'MERGEABLE') throw new Error(`PR #${n} is not mergeable: ${String(pr.mergeable)}`)
  if (['DIRTY', 'CONFLICTING', 'BLOCKED'].includes(String(pr.mergeStateStatus))) {
    throw new Error(`PR #${n} merge state is ${String(pr.mergeStateStatus)}`)
  }
  const lands = loadLandings(root)
  const existing = lands.lands?.[String(n)]
  if (existing !== undefined && OPEN_PHASES.has(existing.phase)) {
    throw new Error(`PR #${n} is already landing in phase ${existing.phase}`)
  }
  git(root, ['fetch', 'origin', `+pull/${n}/head:refs/pr-review/pr-${n}`])
  git(root, ['fetch', 'origin', 'main'])
  const head = git(root, ['rev-parse', `refs/pr-review/pr-${n}`])
  if (head !== pr.headRefOid) throw new Error(`PR #${n} moved from ${pr.headRefOid} to ${head}; retry`)
  if (headContainsMain(root, head)) throw new Error(`PR #${n} already contains origin/main; no sync needed`)
  if (!apply) return { dryRun: true, number: n, change: change[0], head, branch: pr.headRefName }
  try {
    ghRunner([
      'api', '--method', 'PUT', `repos/{owner}/{repo}/pulls/${n}/update-branch`,
      '-f', `expected_head_sha=${head}`,
    ], root)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`update-branch failed for PR #${n}: ${detail}`)
  }
  let newHead = head
  for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
    sleep(pollIntervalMs)
    const text = ghRunner(['pr', 'view', String(n), '--json', 'headRefOid'], root)
    const parsed = JSON.parse(text)
    if (typeof parsed?.headRefOid === 'string' && parsed.headRefOid !== head) {
      newHead = parsed.headRefOid
      break
    }
  }
  if (newHead === head) {
    throw new Error(`the update-branch request for PR #${n} was accepted but the head did not change within ${pollAttempts} polls; recheck the head on the next run`)
  }
  const syncs = lands.syncs !== null && typeof lands.syncs === 'object' && !Array.isArray(lands.syncs) ? lands.syncs : {}
  syncs[String(n)] = { previousHead: head, newHead, at: new Date().toISOString() }
  lands.syncs = syncs
  saveLandings(root, lands)
  return { number: n, change: change[0], previousHead: head, newHead, branch: pr.headRefName }
}

/**
 * Sync every eligible same-repository behind branch in one bounded batch.
 * Read-only unless `apply`; reports one outcome per attempted pull request,
 * a refusal for a candidate whose changed paths could not be read, or an
 * unavailable outcome when the open list stays unavailable.
 */
export function syncBatch({
  root = mainWorktree(),
  gh: ghRunner = gh,
  apply = false,
  limit = 20,
  pollAttempts = 10,
  pollIntervalMs = 1000,
  sleep = sleepSync,
  session,
  token,
} = {}) {
  assertOnMain(root)
  try {
    assertLandingLockFree(root)
  } catch (error) {
    return {
      apply,
      locked: true,
      error: error instanceof Error ? error.message : String(error),
      checked: 0,
      eligible: 0,
      changed: false,
      results: [],
    }
  }
  assertLocalMainNotAhead(root)
  let listed
  try {
    listed = JSON.parse(ghRunner([
      'pr', 'list', '--state', 'open', '--limit', '1000', '--json',
      'number,headRefName,headRefOid,baseRefName,isDraft,isCrossRepository,labels',
    ], root))
  } catch (error) {
    if (!isTransientGhFailure(error)) throw error
    return {
      apply,
      unavailable: true,
      locked: false,
      checked: 0,
      eligible: 0,
      updated: 0,
      changed: false,
      results: [],
      remaining: 0,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  const rows = Array.isArray(listed) ? listed : []
  const results = []
  let updated = 0
  let planned = 0
  let eligible = 0
  let attempted = 0
  for (const row of rows) {
    if (row?.isDraft === true) continue
    if (String(row?.baseRefName ?? '') !== 'main') continue
    if (!Array.isArray(row?.labels) || !row.labels.some((label) => label?.name === LANDING_LABEL)) continue
    const n = Number(row.number)
    let files
    try {
      files = JSON.parse(ghRunner(['pr', 'view', String(n), '--json', 'files'], root)).files
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      results.push({
        number: n,
        status: 'refused',
        previousHead: row.headRefOid,
        reason: `the changed paths of PR #${n} could not be read: ${reason}`,
      })
      continue
    }
    if (activeChangeNames(files).length !== 1) continue
    eligible += 1
    if (apply ? updated >= limit : planned >= limit) continue
    attempted += 1
    try {
      const result = syncLanding({
        root, number: n, gh: ghRunner, apply,
        pollAttempts, pollIntervalMs, sleep,
      })
      if (apply) updated += 1
      else planned += 1
      results.push(apply
        ? { number: n, status: 'synced', previousHead: result.previousHead, newHead: result.newHead }
        : { number: n, status: 'planned', previousHead: result.head, newHead: null })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      results.push({
        number: n,
        status: reason.includes('already contains origin/main') ? 'skipped' : 'refused',
        previousHead: row.headRefOid,
        reason,
      })
    }
  }
  return {
    apply,
    locked: false,
    checked: rows.length,
    eligible,
    updated,
    changed: results.some((entry) => entry.status === 'synced'),
    results,
    remaining: Math.max(0, eligible - attempted),
  }
}

/** Resolve the pr review record for one landing. */
function reviewRecordPath(root, entry) {
  const paths = landPaths(root)
  const directory = join(paths.commonDir, 'openspec-flow', 'review')
  let key = `local#${entry.change}`
  if (!existsSync(join(directory, key)) && existsSync(directory)) {
    const match = readdirSync(directory).find((name) => name.endsWith(`#${entry.change}`))
    if (match !== undefined) key = match
  }
  return join(directory, key, 'pr-review.json')
}

/** Verify the landing checkout and apply record still match the reviewed tree. */
function assertReviewRecord(root, entry, expectedTree = entry.reviewedTree) {
  if (gitMaybe(entry.worktree, ['status', '--porcelain']) !== '') {
    throw new Error(`the landing checkout ${entry.worktree} is not clean`)
  }
  const tree = git(entry.worktree, ['rev-parse', 'HEAD^{tree}'])
  if (expectedTree !== null && expectedTree !== undefined && tree !== expectedTree) {
    throw new Error(`the landing tree ${tree} does not match reviewed tree ${expectedTree}`)
  }
  const recordFile = reviewRecordPath(root, entry)
  const record = readJson(recordFile)
  if (record === undefined) throw new Error(`the pr review record ${recordFile} is missing`)
  if (record.state !== 'passed') throw new Error(`the pr review state is ${String(record.state)}, not passed`)
  if (record.treeSha !== tree) throw new Error(`the pr review tree ${String(record.treeSha)} does not match ${tree}`)
  return tree
}

/** Verify the reviewed tree and advance to reviewed. */
export function reviewedLanding({ root = mainWorktree(), number, apply = false, session, token } = {}) {
  const n = requireNumber(number)
  assertLandingLockFree(root, { session, token })
  const lands = loadLandings(root)
  const entry = lands.lands[String(n)]
  if (entry === undefined) throw new Error(`PR #${n} has no landing state; run prepare first`)
  if (['reviewed', 'archive-pending', 'archive-failed', MAIN_SYNC_FAILED_PHASE, 'archived', 'push-pending', 'pushed'].includes(entry.phase)) return entry
  if (entry.phase !== 'prepared') throw new Error(`PR #${n} landing phase is ${entry.phase}, not prepared`)
  if (!apply) return { dryRun: true, entry }
  const watch = loadState(root)
  if (watch.prs?.[String(n)]?.head !== entry.prHead) {
    throw new Error(`PR #${n} head moved; run prepare again before reviewed`)
  }
  const head = git(entry.worktree, ['rev-parse', 'HEAD'])
  if (head !== entry.landingHead) throw new Error(`the landing head moved from ${entry.landingHead} to ${head}`)
  const tree = assertReviewRecord(root, entry)
  entry.reviewedTree = tree
  entry.phase = 'reviewed'
  entry.error = null
  entry.updatedAt = new Date().toISOString()
  saveLandings(root, lands)
  return entry
}


/** Resume the post-merge steps after a successful gh merge. */
function completeMergedLanding(root, lands, entry) {
  try {
    git(root, ['fetch', 'origin', 'main'])
    git(root, ['merge', '--ff-only', 'refs/remotes/origin/main'])
    const mergedHead = git(root, ['rev-parse', 'HEAD'])
    const mergedTree = git(root, ['rev-parse', 'HEAD^{tree}'])
    entry.mergedHead = mergedHead
    entry.updatedAt = new Date().toISOString()
    if (mergedTree !== entry.reviewedTree) {
      entry.phase = 'tree-mismatch'
      entry.error = `merged tree ${mergedTree} differs from reviewed tree ${entry.reviewedTree}`
      saveLandings(root, lands)
      throw new Error(entry.error)
    }
    entry.phase = 'archive-pending'
    entry.error = null
    saveLandings(root, lands)
    return entry
  } catch (error) {
    if (entry.phase !== 'tree-mismatch') {
      const detail = error instanceof Error ? error.message : String(error)
      entry.phase = MAIN_SYNC_FAILED_PHASE
      entry.error = `PR #${entry.number} is merged on GitHub but local main does not contain the merge: ${detail}. Align local main with origin/main, then run merge again so the merged tree is checked; do not review again.`
      entry.updatedAt = new Date().toISOString()
      saveLandings(root, lands)
      throw new Error(entry.error)
    }
    throw error instanceof Error ? error : new Error(String(error))
  }
}

/** Merge the reviewed pull request with gh rebase. */
export function mergeLanding({ root = mainWorktree(), number, gh: ghRunner = gh, apply = false, session, token } = {}) {
  const n = requireNumber(number)
  assertOnMain(root)
  assertLandingLockFree(root, { session, token })
  const lands = loadLandings(root)
  const entry = lands.lands[String(n)]
  if (entry === undefined) throw new Error(`PR #${n} has no landing state`)
  if (!apply) return { dryRun: true, entry }
  if (entry.merged === true) {
    if (['archived', 'push-pending', 'pushed'].includes(entry.phase)) return entry
    if (entry.phase === 'tree-mismatch') throw new Error(entry.error)
    return completeMergedLanding(root, lands, entry)
  }
  if (['archive-pending', 'archive-failed', 'archived', 'push-pending', 'pushed'].includes(entry.phase)) return entry
  if (entry.phase !== 'reviewed') throw new Error(`PR #${n} landing phase is ${entry.phase}, not reviewed`)
  assertReviewRecord(root, entry)
  const failMergeGate = (message) => {
    entry.phase = 'failed'
    entry.error = message
    entry.updatedAt = new Date().toISOString()
    saveLandings(root, lands)
    throw new Error(message)
  }
  git(root, ['fetch', 'origin', 'main'])
  git(root, ['fetch', 'origin', `+pull/${n}/head:refs/pr-review/pr-${n}`])
  // Read the pull request after the fetches so the base tip GitHub reports is as
  // fresh as the local ref the gate compares against.
  const pr = readPullRequest({ root, number: n, gh: ghRunner })
  const sameRepository = pr.isCrossRepository !== true
  const fetched = git(root, ['rev-parse', `refs/pr-review/pr-${n}`])
  if (fetched !== entry.prHead) failMergeGate(`PR #${n} head moved; prepare and review again`)
  const originMain = git(root, ['rev-parse', 'refs/remotes/origin/main'])
  if (originMain !== entry.preMergeMain) {
    failMergeGate(sameRepository ? 'origin/main moved; sync and review again' : 'origin/main moved; the author must update the branch')
  }
  if (!headContainsMain(root, entry.prHead)) failMergeGate(latestMainMessage(n, sameRepository))
  const plan = planLandingChecked({ root, number: n, gh: ghRunner, checkAhead: false, session, token })
  if (plan.head !== entry.prHead) failMergeGate(`PR #${n} head moved; prepare and review again`)
  if (plan.change !== entry.change) throw new Error(`PR #${n} change changed from ${entry.change} to ${plan.change}`)
  // The reported base tip only cross-checks the fetch above: it can lag behind the
  // branch, so a differing value names both commits instead of asserting a direction.
  if (pr.baseRefOid !== entry.preMergeMain) {
    failMergeGate(sameRepository
      ? `PR #${n} landing recorded main at ${entry.preMergeMain}, but GitHub reports ${String(pr.baseRefOid)}; run sync and review again`
      : `PR #${n} landing recorded main at ${entry.preMergeMain}, but GitHub reports ${String(pr.baseRefOid)}; the author must update the branch`)
  }
  try {
    ghRunner(['pr', 'merge', String(n), '--rebase', '--match-head-commit', plan.head], root)
  } catch (error) {
    entry.phase = 'failed'
    entry.error = `gh pr merge failed: ${error instanceof Error ? error.message : String(error)}`
    saveLandings(root, lands)
    throw new Error(entry.error)
  }
  entry.merged = true
  entry.phase = MAIN_SYNC_FAILED_PHASE
  entry.error = `PR #${n} is merged on GitHub; local main is not synced with origin/main yet`
  saveLandings(root, lands)
  return completeMergedLanding(root, lands, entry)
}

/** Escape one literal for a regular expression. */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/** Resolve the one archived directory named `<date>-<change>`. */
function archivedDirectory(root, change) {
  assertSafeSegment(change)
  let names
  try {
    names = readdirSync(join(root, 'openspec', 'changes', 'archive'))
  } catch {
    throw new Error(`the change ${change} has no archive directory`)
  }
  const pattern = new RegExp(`^[0-9]{4}-[0-9]{2}-[0-9]{2}-${escapeRegExp(change)}$`, 'u')
  const matches = names.filter((name) => pattern.test(name))
  if (matches.length === 0) throw new Error(`the change ${change} has no archive directory`)
  if (matches.length > 1) throw new Error(`the change ${change} has more than one archive directory: ${matches.join(', ')}`)
  return `openspec/changes/archive/${matches[0]}`
}

/** The capability directories the archived change's own delta names. */
function archivedCapabilities(root, archiveRelative) {
  const specs = join(root, archiveRelative, 'specs')
  if (!existsSync(specs)) return []
  const specsRoot = join(root, 'openspec', 'specs')
  const directories = []
  for (const entry of readdirSync(specs, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    assertSafeSegment(entry.name)
    const absolute = resolve(specsRoot, entry.name)
    if (absolute !== specsRoot && !absolute.startsWith(`${specsRoot}${sep}`)) {
      throw new Error(`the archived capability '${entry.name}' leaves openspec/specs`)
    }
    directories.push(`openspec/specs/${entry.name}`)
  }
  return directories
}

/** Whether one repository-relative path is a directory or under it. */
function under(path, directory) {
  return path === directory || path.startsWith(`${directory}/`)
}

/** Whether a status line is an unstaged deletion. */
function isDeletion(line) {
  return line.length > 1 && line[1] === 'D'
}

/** Refuse a source tree the archive did not leave in its own output scope. */
function assertArchiveReady(root, change, archiveRelative, capabilities) {
  assertOnMain(root)
  const staged = git(root, ['diff', '--cached', '--no-renames', '--name-only'])
  if (staged !== '') throw new Error(`the archive needs an empty index; commit or unstage these changes first:\n${staged}`)
  const changeDir = changeDirectory(change)
  const problems = []
  const status = capture('git', ['-C', root, 'status', '--porcelain', '--untracked-files=all'])
  for (const line of status.split('\n').filter((value) => value !== '')) {
    const path = statusLinePath(line)
    if (path === '') continue
    if (under(path, changeDir)) {
      if (!isDeletion(line)) problems.push(line)
      continue
    }
    if (under(path, archiveRelative) || capabilities.some((directory) => under(path, directory))) continue
    if (under(path, 'openspec/changes')) continue
    problems.push(line)
  }
  if (problems.length > 0) {
    throw new Error(`the archive worktree holds paths outside its outputs:\n${problems.join('\n')}`)
  }
}

/** Stage and commit the archive scope, returning the new archive commit. */
function commitArchive(root, change, archiveRelative, capabilities) {
  const existing = capabilities.filter((directory) => existsSync(join(root, directory)))
  git(root, ['add', '-A', '--', archiveRelative, ...existing])
  git(root, ['rm', '-r', '--cached', '--ignore-unmatch', '-q', '--', changeDirectory(change)])
  const staged = git(root, ['diff', '--cached', '--no-renames', '--name-only']).split('\n').filter((value) => value !== '')
  if (staged.length === 0) throw new Error('the archive produced no staged changes')
  const changeDir = changeDirectory(change)
  const allowed = (path) => under(path, archiveRelative)
    || capabilities.some((directory) => under(path, directory))
    || under(path, changeDir)
  const outside = staged.filter((path) => !allowed(path))
  if (outside.length > 0) throw new Error(`the archive would commit paths outside its scope:\n${outside.join('\n')}`)
  git(root, ['commit', '-m', `chore(openspec): archive ${change}`])
  return git(root, ['rev-parse', 'HEAD'])
}

/** Verify a commit made outside the command covers exactly the archive scope. */
function verifyArchiveCommit(root, change, commit, archiveRelative, capabilities) {
  assertOnMain(root)
  const head = git(root, ['rev-parse', 'HEAD'])
  if (commit !== head) throw new Error(`the archive commit ${commit} is not HEAD`)
  const paths = git(root, ['show', '--no-renames', '--name-only', '--format=', commit]).split('\n').filter((value) => value !== '')
  const changeDir = changeDirectory(change)
  const allowed = (path) => under(path, archiveRelative)
    || capabilities.some((directory) => under(path, directory))
    || under(path, changeDir)
  const outside = paths.filter((path) => !allowed(path))
  if (outside.length > 0) throw new Error(`the archive commit changes paths outside its scope:\n${outside.join('\n')}`)
  const staged = git(root, ['diff', '--cached', '--no-renames', '--name-only'])
  if (staged !== '') throw new Error(`the archive needs an empty index; commit or unstage these changes first:\n${staged}`)
  const dirt = filterUnrelatedChangeStatus(gitStatusPorcelain(root), changeDir)
  if (dirt.length > 0) throw new Error(`the archive worktree is not clean:\n${dirt.join('\n')}`)
}

/** Commit the archive, or verify a commit made elsewhere. */
export function archiveLanding({ root = mainWorktree(), number, commit, apply = false, session, token } = {}) {
  const n = requireNumber(number)
  assertLandingLockFree(root, { session, token })
  const lands = loadLandings(root)
  const entry = lands.lands[String(n)]
  if (entry === undefined) throw new Error(`PR #${n} has no landing state`)
  if (entry.phase === 'archived' || entry.phase === 'pushed') return entry
  if (!['archive-pending', 'archive-failed'].includes(entry.phase)) {
    throw new Error(`PR #${n} landing phase is ${entry.phase}, not archive-pending`)
  }
  if (!apply) return { dryRun: true, entry }
  try {
    const tracked = git(root, ['ls-files', '--', changeDirectory(entry.change)])
      .split('\n')
      .filter((value) => value !== '')
    if (tracked.some((path) => existsSync(join(root, path)))) {
      throw new Error(`the change ${entry.change} is still active; archive it first`)
    }
    const archiveRelative = archivedDirectory(root, entry.change)
    const capabilities = archivedCapabilities(root, archiveRelative)
    let head
    if (commit === undefined) {
      assertArchiveReady(root, entry.change, archiveRelative, capabilities)
      head = commitArchive(root, entry.change, archiveRelative, capabilities)
    } else {
      verifyArchiveCommit(root, entry.change, commit, archiveRelative, capabilities)
      head = commit
    }
    entry.archiveCommit = head
    entry.phase = 'archived'
    entry.error = null
    entry.updatedAt = new Date().toISOString()
    saveLandings(root, lands)
    return entry
  } catch (error) {
    entry.phase = 'archive-failed'
    entry.error = error instanceof Error ? error.message : String(error)
    entry.updatedAt = new Date().toISOString()
    saveLandings(root, lands)
    throw new Error(`archive failed: ${entry.error}`)
  }
}

/** Record the pushed head after the session pushes main. */
export function pushLanding({ root = mainWorktree(), number, apply = false, session, token } = {}) {
  const n = requireNumber(number)
  assertLandingLockFree(root, { session, token })
  const lands = loadLandings(root)
  const entry = lands.lands[String(n)]
  if (entry === undefined) throw new Error(`PR #${n} has no landing state`)
  if (entry.phase === 'pushed') return entry
  if (!['archived', 'push-pending'].includes(entry.phase)) {
    throw new Error(`PR #${n} landing phase is ${entry.phase}, not archived`)
  }
  if (!apply) return { dryRun: true, entry }
  try {
    git(root, ['fetch', 'origin', 'main'])
    const head = git(root, ['rev-parse', 'HEAD'])
    const origin = git(root, ['rev-parse', 'refs/remotes/origin/main'])
    if (head !== origin) throw new Error(`main ${head} is not pushed; origin/main is ${origin}`)
    entry.pushedHead = head
    entry.phase = 'pushed'
    entry.error = null
    entry.updatedAt = new Date().toISOString()
    saveLandings(root, lands)
    return entry
  } catch (error) {
    entry.phase = 'push-pending'
    entry.error = error instanceof Error ? error.message : String(error)
    entry.updatedAt = new Date().toISOString()
    saveLandings(root, lands)
    throw new Error(`push failed: ${entry.error}`)
  }
}

/** Finish a pushed landing and clean its checkout. */
export function finishLanding({ root = mainWorktree(), number, apply = false, session, token } = {}) {
  const n = requireNumber(number)
  assertLandingLockFree(root, { session, token })
  const lands = loadLandings(root)
  const entry = lands.lands[String(n)]
  if (entry === undefined) throw new Error(`PR #${n} has no landing state`)
  if (entry.phase !== 'pushed') throw new Error(`PR #${n} landing phase is ${entry.phase}, not pushed`)
  if (!apply) return { dryRun: true, entry }
  const head = git(root, ['rev-parse', 'HEAD'])
  if (!isAncestor(root, entry.pushedHead, head)) {
    throw new Error(`the pushed head ${entry.pushedHead} is not contained in HEAD ${head}; run state --forget ${n} --apply to drop the entry`)
  }
  const originMain = gitMaybe(root, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'])
  if (originMain !== undefined && !isAncestor(root, entry.pushedHead, originMain)) {
    throw new Error(`the pushed head ${entry.pushedHead} is not contained in origin/main ${originMain}; run state --forget ${n} --apply to drop the entry`)
  }
  if (existsSync(join(root, 'openspec', 'changes', entry.change))) throw new Error(`the change ${entry.change} is still active`)
  const manifest = {
    number: n,
    change: entry.change,
    prHead: entry.prHead,
    preMergeMain: entry.preMergeMain,
    landingHead: entry.landingHead,
    reviewedTree: entry.reviewedTree,
    mergedHead: entry.mergedHead,
    archiveCommit: entry.archiveCommit,
    pushedHead: entry.pushedHead,
    finishedAt: new Date().toISOString(),
  }
  writeJson(join(landPaths(root).manifests, `pr-${n}-${entry.mergedHead}.json`), manifest)
  if (ownsLandingWorktree(root, entry)) {
    if (existsSync(entry.worktree)) git(root, ['worktree', 'remove', '--force', entry.worktree])
  } else if (existsSync(String(entry.worktree ?? ''))) {
    git(entry.worktree, ['switch', '--detach'])
  }
  deleteLandingBranch(root, entry)
  forgetPullRequest({ root, number: n, change: entry.change })
  delete lands.lands[String(n)]
  saveLandings(root, lands)
  const lock = readLockOwner(root)
  if (lock !== undefined && typeof session === 'string' && lock.ownerSession === session) {
    releaseLock({ root, session, token: lock.token })
  }
  return manifest
}

/** Abandon a pre-merge landing and remove its checkout. */
export function abandonLanding({ root = mainWorktree(), number, apply = false, session, token } = {}) {
  const n = requireNumber(number)
  assertLandingLockFree(root, { session, token })
  const lands = loadLandings(root)
  const entry = lands.lands[String(n)]
  if (entry === undefined) throw new Error(`PR #${n} has no landing state`)
  if (!ABANDONABLE_PHASES.has(entry.phase)) {
    throw new Error(`PR #${n} is ${entry.phase}; only a pre-merge landing can be abandoned`)
  }
  if (entry.merged === true || entry.mergedHead !== null) throw new Error(`PR #${n} is already merged; archive it instead of abandoning`)
  if (!apply) return { dryRun: true, entry }
  removeLandingCheckout(root, entry)
  delete lands.lands[String(n)]
  saveLandings(root, lands)
  return { abandoned: n }
}

/** Read or forget landing state. */
export function stateLanding({ root = mainWorktree(), number, forget = false, apply = false } = {}) {
  const lands = loadLandings(root)
  if (!forget) return lands
  const n = requireNumber(number)
  const entry = lands.lands[String(n)]
  if (entry === undefined) throw new Error(`PR #${n} has no landing state`)
  if (!apply) return { dryRun: true, entry }
  if (!TERMINAL_PHASES.has(entry.phase)) throw new Error(`PR #${n} is still ${entry.phase}; finish or abandon it first`)
  removeLandingCheckout(root, entry)
  delete lands.lands[String(n)]
  saveLandings(root, lands)
  return { forgotten: n }
}

/** Render usage. */
export function usage() {
  return [
    'usage: node scripts/pr-review-land.mjs <command> <pr> [options]',
    '',
    'commands:',
    '  candidates                            list landing candidates without writing',
    '  plan <n>                              check landing gates without writing',
    '  sync <n> --apply                      update a behind same-repository branch',
    '  sync-batch                            update every eligible labeled behind branch',
    '  prepare <n> --apply                   create the landing branch at the head',
    '  reviewed <n> --apply                  record the passed review tree',
    '  merge <n> --apply                     merge with gh pr merge --rebase',
    '  archive <n> [--commit <sha>] --apply  commit or verify the archive',
    '  push <n> --apply                      record the pushed main head',
    '  finish <n> --apply                    write the manifest and clean up',
    '  abandon <n> --apply                   remove a pre-merge landing',
    '  state [--forget <n> | --fail <n> --error <text>] --apply',
    '',
    'The landing command never pushes, archives or merges without --apply.',
    'A contributor landing run may pass --session <id> so its own landing.lock is accepted;',
    '--token is optional and must match when supplied.',
  ].join('\n')
}

/** Parse a landing command line. */
export function parseArgs(argv) {
  const args = [...argv]
  const command = args.shift()
  if (command === undefined || command === '--help' || command === '-h') return { command: 'help' }
  if (!['candidates', 'sync-batch', 'plan', 'sync', 'prepare', 'reviewed', 'merge', 'archive', 'push', 'finish', 'abandon', 'state'].includes(command)) {
    throw new LandUsageError(`unknown command '${command}'`)
  }
  const options = { command, apply: false, commit: undefined, forget: undefined, fail: undefined, error: undefined, session: undefined, token: undefined }
  const positional = []
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index]
    if (value === '--apply') options.apply = true
    else if (value === '--commit' || value === '--forget' || value === '--fail' || value === '--error' || value === '--session' || value === '--token') {
      const next = args[index + 1]
      if (next === undefined || next === '' || next.startsWith('--')) throw new LandUsageError(`${value} needs a value`)
      if (value === '--commit') options.commit = next
      else if (value === '--error') options.error = next
      else if (value === '--fail') options.fail = requireNumber(next)
      else if (value === '--session') options.session = next
      else if (value === '--token') options.token = next
      else options.forget = next
      index += 1
    } else if (value.startsWith('--')) throw new LandUsageError(`unknown argument '${value}'`)
    else positional.push(value)
  }
  if (command === 'candidates') {
    if (positional.length > 0) throw new LandUsageError('candidates takes no positional argument')
    if (options.apply) throw new LandUsageError('candidates is read-only and takes no --apply')
    if (options.commit !== undefined || options.forget !== undefined || options.fail !== undefined
      || options.error !== undefined || options.session !== undefined || options.token !== undefined) {
      throw new LandUsageError('candidates takes no command options')
    }
    return options
  }
  if (command === 'sync-batch') {
    if (positional.length > 0) throw new LandUsageError('sync-batch takes no positional argument')
    if (options.commit !== undefined || options.forget !== undefined || options.fail !== undefined
      || options.error !== undefined) {
      throw new LandUsageError('sync-batch takes no --commit, --forget, --fail or --error')
    }
    return options
  }
  if (command === 'state') {
    if (positional.length > 0) throw new LandUsageError('state takes no positional argument')
    if (options.fail !== undefined && options.forget !== undefined) throw new LandUsageError('state takes --forget or --fail, not both')
    if (options.fail === undefined && options.error !== undefined) throw new LandUsageError('--error needs state --fail')
    if (options.fail !== undefined && (options.error === undefined || options.error.trim() === '')) {
      throw new LandUsageError('state --fail needs a non-empty --error')
    }
    if (options.commit !== undefined) throw new LandUsageError('state takes no --commit')
    if (options.session !== undefined || options.token !== undefined) throw new LandUsageError('state takes no --session or --token')
    return options
  }
  if (options.fail !== undefined || options.error !== undefined) throw new LandUsageError('--fail and --error belong to state')
  if (positional.length !== 1) throw new LandUsageError(`${command} needs one PR number`)
  options.number = requireNumber(positional[0])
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
    if (options.command === 'candidates') {
      const result = listLandingCandidates({ root })
      write(`${JSON.stringify(result, null, 2)}\n`)
      return 0
    }
    if (options.command === 'sync-batch') {
      const result = withRunTelemetry(root, 'sync-batch', () => withRunLock(root, () => syncBatch({
        root, apply: options.apply, session: options.session, token: options.token,
      })))
      write(`${JSON.stringify(result, null, 2)}\n`)
      return 0
    }
    if (options.command === 'state') {
      const result = options.fail !== undefined
        ? failLanding({ root, number: options.fail, error: options.error, apply: options.apply })
        : stateLanding({
          root,
          number: options.forget,
          forget: options.forget !== undefined,
          apply: options.apply,
        })
      write(`${JSON.stringify(result, null, 2)}\n`)
      return 0
    }
    const result = withRunTelemetry(root, options.command, () => withRunLock(root, () => {
      const shared = { root, number: options.number, apply: options.apply, session: options.session, token: options.token }
      if (options.command === 'plan') return planLanding(shared)
      if (options.command === 'sync') return syncLanding(shared)
      if (options.command === 'prepare') return prepareLanding(shared)
      if (options.command === 'reviewed') return reviewedLanding(shared)
      if (options.command === 'merge') return mergeLanding(shared)
      if (options.command === 'archive') {
        return archiveLanding({ ...shared, commit: options.commit })
      }
      if (options.command === 'push') return pushLanding(shared)
      if (options.command === 'abandon') return abandonLanding(shared)
      return finishLanding(shared)
    }))
    write(`${JSON.stringify(result, null, 2)}\n`)
    return 0
  } catch (error) {
    write(`${error instanceof Error ? error.message : String(error)}\n`)
    return error instanceof LandUsageError ? 2 : 1
  }
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main()
}
