import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { ghRead } from '../scripts/gh-exec.mjs'

import {
  LANDING_LABEL,
  OPEN_PHASES,
  PR_LIST_LIMIT,
  REVIEW_FAILED_PHASE,
  abandonLanding,
  assertLandingLockFree,
  assertNotLocal,
  archiveLanding,
  assertSingleLanding,
  failLanding,
  finishLanding,
  hasLandingLabel,
  isGhWrite,
  isHeadPoll,
  listLandingCandidates,
  loadLandings,
  main,
  mergeLanding,
  parseArgs,
  planLanding,
  prepareLanding,
  pushLanding,
  reviewedLanding,
  saveLandings,
  stateLanding,
  syncLanding,
  syncBatch,
  trustedPass,
} from '../scripts/pr-review-land.mjs'
import { OWNER_REVIEW_LABEL } from '../scripts/pr-review-owner-review.mjs'
import { loadState, resolvePaths, saveLocalState, saveState } from '../scripts/pr-review-watch.mjs'
import { acquireLock, forceRelease } from '../scripts/pr-review-lock.mjs'
import { cleanupTempDirs, tempDir } from './temp.mjs'
import { initFixtureRepo } from './git-fixture.mjs'

test.after(cleanupTempDirs)

const HEAD = 'a'.repeat(40)
const LOGIN = 'maintainer'

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

function makeRepo() {
  const root = tempDir('dsh-pr-review-land-')
  initFixtureRepo(root, ['-q', '-b', 'main'])
  git(root, ['config', 'user.email', 'test@example.com'])
  git(root, ['config', 'user.name', 'Test'])
  const change = join(root, 'openspec', 'changes', 'widget')
  mkdirSync(change, { recursive: true })
  writeFileSync(join(change, '.openspec.yaml'), 'schema: spec-driven\n')
  writeFileSync(join(change, 'proposal.md'), '# Widget\n')
  mkdirSync(join(root, 'openspec', 'changes', 'archive'), { recursive: true })
  writeFileSync(join(root, '.gitignore'), '.cache/\n')
  writeFileSync(join(root, 'README.md'), 'base\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', 'initial'])
  const remote = tempDir('dsh-pr-review-land-remote-')
  initFixtureRepo(remote, ['--bare', '-q'])
  git(root, ['remote', 'add', 'origin', remote])
  git(root, ['push', '-q', '-u', 'origin', 'main'])
  return { root, remote }
}

function addPullRequest(root, remote, change = 'widget', line = 'feature') {
  git(root, ['checkout', '-q', '-b', 'pr-branch'])
  writeFileSync(join(root, 'feature.txt'), `${line}\n`)
  git(root, ['add', 'feature.txt'])
  git(root, ['commit', '-qm', 'pr change'])
  const head = git(root, ['rev-parse', 'HEAD'])
  git(root, ['push', '-q', 'origin', 'HEAD:refs/pull/12/head'])
  git(root, ['checkout', '-q', 'main'])
  const worktree = join(resolvePaths(root).worktrees, 'pr-12')
  const state = {
    schemaVersion: 1,
    prs: {
      12: {
        number: 12,
        head,
        base: git(root, ['merge-base', 'origin/main', head]),
        baseTip: git(root, ['rev-parse', 'origin/main']),
        change,
        worktree,
        round: 1,
        status: 'commented',
        error: null,
        commentId: 'https://example.test/comment/1',
        updatedAt: new Date().toISOString(),
      },
    },
  }
  saveState(root, state)
  prBaseRefOid = git(root, ['rev-parse', 'refs/remotes/origin/main'])
  return { head, worktree }
}

/** The base tip GitHub reports for the fixture repository's pull request. */
let prBaseRefOid = 'b'.repeat(40)

function prJson(head, baseRefName = 'main', overrides = {}) {
  return JSON.stringify({
    number: 12,
    state: 'OPEN',
    isDraft: false,
    headRefOid: head,
    baseRefOid: prBaseRefOid,
    baseRefName,
    headRefName: 'pr-branch',
    statusCheckRollup: [{ conclusion: 'SUCCESS' }],
    files: [{ path: 'openspec/changes/widget/proposal.md' }, { path: 'feature.txt' }],
    labels: [{ name: LANDING_LABEL }],
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'BEHIND',
    comments: [{
      author: { login: LOGIN },
      body: `## Apply review\n\n**Review result:** passed\n\n<!-- pr-review: pr=12 head=${head} round=1 format=2 -->`,
    }],
    ...overrides,
  })
}

function fakeGh({ pr = {}, list = [], onMerge } = {}) {
  const calls = []
  const runner = (args, cwd) => {
    calls.push([...args])
    if (args[0] === 'api') return LOGIN
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify(pr)
    if (args[0] === 'pr' && args[1] === 'list') return JSON.stringify(list)
    if (args[0] === 'pr' && args[1] === 'merge') {
      if (onMerge) onMerge(cwd)
      return 'merged'
    }
    throw new Error(`unexpected gh ${args.join(' ')}`)
  }
  runner.calls = calls
  return runner
}

/** The recorded `gh pr merge` invocations, as argument lists. */
function mergeCalls(runner) {
  return runner.calls.filter((args) => args[0] === 'pr' && args[1] === 'merge')
}

/** A PR view that reports `base` as the base branch tip GitHub holds. */
function prAtBase(head, base, overrides = {}) {
  return JSON.parse(prJson(head, 'main', { baseRefOid: base, ...overrides }))
}

function reviewRecord(root, tree, state = 'passed') {
  const paths = resolvePaths(root)
  const directory = join(paths.commonDir, 'openspec-flow', 'review', 'local#widget')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'pr-review.json'), `${JSON.stringify({ state, treeSha: tree }, null, 2)}\n`)
}

function writeParallelDraft(root) {
  mkdirSync(join(root, 'openspec', 'changes', 'other'), { recursive: true })
  writeFileSync(join(root, 'openspec', 'changes', 'other', 'proposal.md'), '# Other\n')
}

function moveWidgetToArchive(root, name = '2026-01-01-widget') {
  renameSync(join(root, 'openspec/changes/widget'), join(root, 'openspec/changes/archive', name))
}

function landingToArchivePending({ changeSpec = false, draft = false } = {}) {
  const { root, remote } = makeRepo()
  if (draft) writeParallelDraft(root)
  if (changeSpec) {
    const directory = join(root, 'openspec', 'changes', 'widget', 'specs', 'widget')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'spec.md'), '# Widget spec\n')
    git(root, ['add', '.'])
    git(root, ['commit', '-qm', 'add the widget delta'])
    git(root, ['push', '-q', 'origin', 'main'])
  }
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  const onMerge = () => {
    git(root, ['push', '-q', 'origin', `${prepared.landingHead}:refs/heads/main`])
  }
  mergeLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)), onMerge }) })
  return { root, remote, prepared }
}

function landingToReviewed() {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  return { root, remote, head, prepared }
}

test('help and argument parsing are strict', () => {
  assert.equal(parseArgs(['--help']).command, 'help')
  assert.equal(parseArgs(['plan', '12']).number, 12)
  assert.equal(parseArgs(['archive', '12', '--commit', 'abc', '--apply']).commit, 'abc')
  assert.equal(parseArgs(['candidates']).command, 'candidates')
  const failed = parseArgs(['state', '--fail', '12', '--error', 'reviewer gone', '--apply'])
  assert.equal(failed.fail, 12)
  assert.equal(failed.error, 'reviewer gone')
  assert.equal(failed.apply, true)
  assert.throws(() => parseArgs(['state', '--fail', '12', '--apply']), /non-empty --error/)
  assert.throws(() => parseArgs(['candidates', '--apply']), /read-only/)
  assert.throws(() => parseArgs(['plan', '12', '--fail', '3']), /belong to state/)
  assert.throws(() => parseArgs(['plan']), /needs one PR number/)
  assert.throws(() => parseArgs(['wat', '12']), /unknown command/)
  let help = ''
  assert.equal(main(['--help'], (text) => { help += text }), 0)
  assert.match(help, /pr-review-land/)
  assert.match(help, /candidates/)
})

test('landing documentation names the label, candidates, resume and every phase', () => {
  const doc = readFileSync(new URL('../docs/pr-review.md', import.meta.url), 'utf8')
  assert.match(doc, /`mergeable`/)
  assert.match(doc, /gh pr merge <n> --rebase/)
  assert.match(doc, /--match-head-commit <head>/)
  assert.match(doc, /`baseRefOid`/)
  assert.match(doc, /openspec_archive/)
  assert.match(doc, /tree-mismatch/)
  assert.match(doc, /main-sync-failed/)
  assert.match(doc, /pr-review-land\.mjs candidates/)
  assert.match(doc, /sync <n> --apply/)
  assert.match(doc, /update-branch/)
  assert.match(doc, /same-repository/)
  assert.match(doc, /latest main/)
  assert.match(doc, /action=resume/)
  assert.match(doc, /state=passed/)
  assert.match(doc, /state=in-review/)
  assert.match(doc, /treeSha/)
  assert.match(doc, /landing tree/)
  assert.match(doc, /action=wait/)
  assert.match(doc, /without disposing a finding/)
  assert.match(doc, /state --fail/)
  assert.match(doc, /the landing `state --forget <n> --apply`/)
  assert.doesNotMatch(doc, /state <n> --forget/)
  assert.match(doc, /`review-failed`/)
  assert.match(doc, /A `pushed` landing only waits for its cleanup/)
  assert.match(doc, /`finish` retries it without pushing again/)
  assert.match(doc, /When the landing state holds a `pushed` entry/)
  assert.doesNotMatch(doc, /- pushed: node scripts\/pr-review-land\.mjs finish/)
  assert.match(doc, /landing is review-failed: <error>/)
  assert.match(doc, /abandon <n> --apply to clear the landing/)
  assert.match(doc, new RegExp(`capped at ${PR_LIST_LIMIT}`), 'the documented listing cap is the constant')
  assert.match(doc, /pr-<n>-land/)
  assert.match(doc, /`blocked` landing reports the rebase conflict/)
  assert.doesNotMatch(doc, /rebases the head again/)
  assert.match(doc, /creates `pr-land\/<n>` at the new head/)
  assert.match(doc, /detaches the stale shared checkout in place/)
  assert.doesNotMatch(doc, /removes the stale checkout/)
  assert.match(doc, /every five minutes/)
  assert.match(doc, /archive <n> --apply/)
  assert.match(doc, /body is empty/)
  assert.match(doc, /capability directories/)
  assert.match(doc, /completes the remaining steps of that landing/)
  const agents = readFileSync(new URL('../AGENTS.md', import.meta.url), 'utf8')
  assert.match(agents, /tolerates other changes' uncommitted planning files/)
  assert.match(agents, /subject-only commit/)

  const start = doc.indexOf('Run the PR review watch for this repository')
  assert.notEqual(start, -1)
  const prompt = doc.slice(start, doc.indexOf('\n```', start))
  assert.match(prompt, /When the preflight's `terminal` list names a pull\s+request, report that\s+phase and stop/u,
    'the prompt stops on the terminal failure phases it reads from the preflight')
  const documented = [...prompt.matchAll(/^ {3}- ([a-z-]+):/gm)].map((match) => match[1])
  assert.deepEqual(new Set(documented), OPEN_PHASES)
  for (const phase of OPEN_PHASES) {
    const at = prompt.indexOf(`   - ${phase}:`)
    const next = prompt.indexOf('\n   - ', at + 1)
    const instruction = prompt.slice(at, next === -1 ? undefined : next)
    assert.match(instruction, /then stop/, `the ${phase} phase must stop the run`)
  }
  const archived = prompt.slice(prompt.indexOf('   - archived:'), prompt.indexOf('   - push-pending:'))
  assert.match(archived, /git push origin main/, 'archived pushes main before recording the push')
  assert.match(archived, /finish <n> --apply/, 'archived finishes the landing in the same run')
  const pushPending = prompt.slice(prompt.indexOf('   - push-pending:'), prompt.indexOf('   - review-failed:'))
  assert.match(pushPending, /finish <n> --apply/, 'push-pending finishes the landing in the same run')
  const archiveFailed = prompt.slice(prompt.indexOf('   - archive-failed:'), prompt.indexOf('   - archived:'))
  assert.match(archiveFailed, /archive <n> --apply/, 'archive-failed retries the archive command first')
  assert.match(archiveFailed, /only when that\s+command reports the change is still active/u, 'archive-failed archives the change only while it is active')
})

test('the prerequisites name the main-worktree landing and the advisory label', () => {
  const doc = readFileSync(new URL('../docs/pr-review.md', import.meta.url), 'utf8')
  assert.ok(doc.includes('fast-forwards local `main` to `origin/main`'), 'pr-review.md names the landing fast-forward')
  assert.ok(
    doc.includes('only its merge and archive steps run in the main worktree'),
    'pr-review.md scopes the main-worktree write to the merge and archive steps',
  )
  assert.ok(
    doc.includes('queue signal only, not a landing authorization; mergeable is the only landing authorization'),
    'pr-review.md describes owner-review as advisory',
  )
  assert.doesNotMatch(doc, /The script creates its own checkout under `\.cache\/pr-review\/worktrees\/` and never writes the main worktree\./)
  assert.doesNotMatch(doc, /Landing is different: it runs in the main worktree/)
  assert.doesNotMatch(doc, /require owner review before auto merge/)
})

test('label and trusted pass checks are exact', () => {
  assert.equal(hasLandingLabel({ labels: [{ name: LANDING_LABEL }] }), true)
  assert.equal(hasLandingLabel({ labels: [{ name: 'merge' }] }), false)
  const comments = [{ author: { login: LOGIN }, body: `**Review result:** passed\n<!-- pr-review: pr=12 head=${HEAD} round=1 format=2 -->` }]
  assert.equal(trustedPass(comments, LOGIN, 12, HEAD), true)
  assert.equal(trustedPass(comments, 'other', 12, HEAD), false)
  assert.equal(trustedPass([{ ...comments[0], body: '**Review result:** not passed\n<!-- pr-review: pr=12 head=' + HEAD + ' round=1 format=2 -->' }], LOGIN, 12, HEAD), false)
  assert.equal(trustedPass([{ ...comments[0], body: `**Review result:** passed\n<!-- pr-review: pr=12 head=${HEAD} round=1 -->` }], LOGIN, 12, HEAD), false)
})

test('a second unfinished landing is refused', () => {
  assert.throws(() => assertSingleLanding({ lands: { 2: { phase: 'prepared' } } }, 1), /already landing/)
  assert.doesNotThrow(() => assertSingleLanding({ lands: { 2: { phase: 'failed' } } }, 1))
})

test('plan refuses a missing label, a stale head and a non-main base', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const good = fakeGh({ pr: JSON.parse(prJson(head)) })
  assert.equal(planLanding({ root, number: 12, gh: good }).change, 'widget')
  assert.throws(() => planLanding({
    root,
    number: 12,
    gh: fakeGh({ pr: JSON.parse(prJson(head, 'main', { labels: [] })) }),
  }), /no mergeable label/)
  assert.throws(() => planLanding({
    root,
    number: 12,
    gh: fakeGh({ pr: JSON.parse(prJson(head, 'main', { labels: [{ name: OWNER_REVIEW_LABEL }] })) }),
  }), /no mergeable label/)
  assert.equal(loadLandings(root).lands['12'], undefined)
  assert.throws(() => planLanding({
    root,
    number: 12,
    gh: fakeGh({ pr: JSON.parse(prJson(head, 'release')) }),
  }), /targets release, not main/)
})

test('plan and prepare refuse one pull request per landing gate', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const cases = [
    { override: { state: 'CLOSED' }, error: /PR #12 is closed/ },
    { override: { isDraft: true }, error: /PR #12 is a draft/ },
    { override: { files: [{ path: 'README.md' }] }, error: /exactly one active change; found none/ },
    {
      override: {
        files: [
          { path: 'openspec/changes/widget/proposal.md' },
          { path: 'openspec/changes/gadget/proposal.md' },
        ],
      },
      error: /exactly one active change; found widget, gadget/,
    },
    { override: { mergeable: 'CONFLICTING' }, error: /not mergeable: CONFLICTING/ },
    { override: { mergeable: 'UNKNOWN' }, error: /not mergeable: UNKNOWN/ },
    { override: { mergeStateStatus: 'DIRTY' }, error: /merge state is DIRTY/ },
    { override: { mergeStateStatus: 'CONFLICTING' }, error: /merge state is CONFLICTING/ },
    { override: { mergeStateStatus: 'BLOCKED' }, error: /merge state is BLOCKED/ },
  ]
  const landingsFile = join(resolvePaths(root).cache, 'landings.json')
  for (const { override, error } of cases) {
    const runner = fakeGh({ pr: JSON.parse(prJson(head, 'main', override)) })
    assert.throws(() => planLanding({ root, number: 12, gh: runner }), error)
    assert.throws(() => prepareLanding({ root, number: 12, gh: runner, apply: true }), error)
    assert.equal(mergeCalls(runner).length, 0)
  }
  assert.equal(existsSync(landingsFile), false)
  assert.equal(loadLandings(root).lands['12'], undefined)
})

test('prepare refuses a second unfinished landing', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  saveLandings(root, { schemaVersion: 1, lands: { 2: { number: 2, phase: 'prepared' } } })
  const runner = fakeGh({ pr: JSON.parse(prJson(head)) })
  assert.throws(
    () => prepareLanding({ root, number: 12, gh: runner, apply: true }),
    /PR #2 is already landing in phase prepared/,
  )
  assert.equal(loadLandings(root).lands['12'], undefined)
  assert.equal(loadLandings(root).lands['2'].phase, 'prepared')
})

test('plan accepts a green newest run after a superseded failure', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const superseded = prJson(head, 'main', {
    statusCheckRollup: [
      { name: 'verify', workflowName: 'ci', conclusion: 'FAILURE', startedAt: '2026-11-23T03:06:12Z' },
      { name: 'verify', workflowName: 'ci', conclusion: 'SUCCESS', startedAt: '2026-11-23T03:27:16Z' },
    ],
  })
  assert.equal(planLanding({ root, number: 12, gh: fakeGh({ pr: JSON.parse(superseded) }) }).change, 'widget')
  const failed = prJson(head, 'main', {
    statusCheckRollup: [
      { name: 'verify', workflowName: 'ci', conclusion: 'SUCCESS', startedAt: '2026-11-23T03:06:12Z' },
      { name: 'verify', workflowName: 'ci', conclusion: 'FAILURE', startedAt: '2026-11-23T03:27:16Z' },
    ],
  })
  assert.throws(() => planLanding({ root, number: 12, gh: fakeGh({ pr: JSON.parse(failed) }) }), /green CI rollup/)
})

test('plan refuses a changes-requested comment and a stale watch head', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const comments = [{ author: { login: LOGIN }, body: `**Review result:** not passed\n<!-- pr-review: pr=12 head=${head} round=1 format=2 -->` }]
  assert.throws(() => planLanding({
    root,
    number: 12,
    gh: fakeGh({ pr: JSON.parse(prJson(head, 'main', { comments })) }),
  }), /trusted pass/)
  const state = JSON.parse(readFileSync(join(resolvePaths(root).cache, 'state.json'), 'utf8'))
  state.prs['12'].head = 'c'.repeat(40)
  writeFileSync(join(resolvePaths(root).cache, 'state.json'), `${JSON.stringify(state, null, 2)}\n`)
  assert.throws(() => planLanding({ root, number: 12, gh: fakeGh({ pr: JSON.parse(prJson(head)) }) }), /head moved/)
})

test('prepare creates the landing branch at the current head and reviewed checks the record tree', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  assert.equal(prepared.phase, 'prepared')
  assert.equal(prepared.landingHead, head)
  assert.equal(prepared.worktree, join(resolvePaths(root).worktrees, 'pr-12-land'))
  assert.equal(existsSync(join(resolvePaths(root).worktrees, 'pr-12')), false)
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  assert.throws(() => reviewedLanding({ root, number: 12, apply: true }), /pr review record/)
  reviewRecord(root, tree)
  const reviewed = reviewedLanding({ root, number: 12, apply: true })
  assert.equal(reviewed.phase, 'reviewed')
  assert.equal(reviewed.reviewedTree, tree)
  const again = reviewedLanding({ root, number: 12, apply: true })
  assert.equal(again.phase, 'reviewed')
})

test('prepare leaves an existing watch checkout clean, detached and at the same head', () => {
  const { root, remote } = makeRepo()
  const { head, worktree: watchWorktree } = addPullRequest(root, remote)
  mkdirSync(resolvePaths(root).worktrees, { recursive: true })
  git(root, ['worktree', 'add', '--detach', watchWorktree, head])
  const before = {
    status: git(watchWorktree, ['status', '--porcelain']),
    head: git(watchWorktree, ['rev-parse', 'HEAD']),
    branch: git(watchWorktree, ['rev-parse', '--abbrev-ref', 'HEAD']),
  }
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)) }) })
  assert.equal(prepared.worktree, join(resolvePaths(root).worktrees, 'pr-12-land'))
  assert.equal(git(watchWorktree, ['status', '--porcelain']), before.status)
  assert.equal(git(watchWorktree, ['rev-parse', 'HEAD']), before.head)
  assert.equal(git(watchWorktree, ['rev-parse', '--abbrev-ref', 'HEAD']), before.branch)
  assert.equal(before.status, '')
  assert.equal(before.head, head)
  assert.equal(before.branch, 'HEAD')
})

test('plan and prepare refuse a behind same-repository head without a landing entry', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  writeFileSync(join(root, 'README.md'), 'main moved\n')
  git(root, ['add', 'README.md'])
  git(root, ['commit', '-qm', 'main moved'])
  git(root, ['push', '-q', 'origin', 'main'])
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  assert.throws(() => planLanding({ root, number: 12, gh: fake }), /behind origin\/main; run sync 12/)
  assert.throws(() => prepareLanding({ root, number: 12, apply: true, gh: fake }), /behind origin\/main; run sync 12/)
  assert.equal(loadLandings(root).lands['12'], undefined)
  assert.equal(git(remote, ['rev-parse', 'refs/pull/12/head']), head)
})

test('a behind head is refused even when a local branch shares the remote name', () => {
  const { root, remote } = makeRepo()
  try {
    const { head } = addPullRequest(root, remote)
    writeFileSync(join(root, 'README.md'), 'main moved\n')
    git(root, ['add', 'README.md'])
    git(root, ['commit', '-qm', 'main moved'])
    git(root, ['push', '-q', 'origin', 'main'])
    // A local branch named `origin/main` sits at the head, so the short name
    // would make the behind head look up to date.
    git(root, ['branch', '-f', 'origin/main', head])
    const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
    assert.throws(() => planLanding({ root, number: 12, gh: fake }), /behind origin\/main; run sync 12/)
    assert.doesNotThrow(() => git(root, ['rev-parse', '--verify', 'refs/heads/origin/main']))
  } finally {
    cleanup(root, remote)
  }
})

test('a local main lead is refused even when a local branch shares the remote name', () => {
  const { root, remote } = makeRepo()
  try {
    const { head } = addPullRequest(root, remote)
    writeFileSync(join(root, 'local-only.txt'), 'local\n')
    git(root, ['add', 'local-only.txt'])
    git(root, ['commit', '-qm', 'local main leads'])
    // The shadow branch points at main, so the short name would report no lead.
    git(root, ['branch', '-f', 'origin/main', 'main'])
    const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
    assert.throws(() => planLanding({ root, number: 12, gh: fake }), /local main leads origin\/main/)
  } finally {
    cleanup(root, remote)
  }
})

test('prepare names the author update for a behind fork head', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  writeFileSync(join(root, 'README.md'), 'main moved\n')
  git(root, ['add', 'README.md'])
  git(root, ['commit', '-qm', 'main moved'])
  git(root, ['push', '-q', 'origin', 'main'])
  const fake = fakeGh({ pr: JSON.parse(prJson(head, 'main', { isCrossRepository: true })) })
  assert.throws(() => prepareLanding({ root, number: 12, apply: true, gh: fake }), /author must update the branch/)
  assert.equal(loadLandings(root).lands['12'], undefined)
})


function setWatchHead(root, head) {
  const file = join(resolvePaths(root).cache, 'state.json')
  const state = JSON.parse(readFileSync(file, 'utf8'))
  state.prs['12'].head = head
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`)
}

function newPullRequestHead(root, remote) {
  git(root, ['checkout', '-q', 'pr-branch'])
  writeFileSync(join(root, 'feature.txt'), `feature ${Date.now()}\n`)
  git(root, ['add', 'feature.txt'])
  git(root, ['commit', '-qm', 'pr follow-up'])
  const head = git(root, ['rev-parse', 'HEAD'])
  git(root, ['push', '-q', 'origin', `${head}:refs/pull/12/head`])
  git(root, ['checkout', '-q', 'main'])
  setWatchHead(root, head)
  return head
}

test('prepare re-preps a moved PR head instead of returning the stale landing', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const first = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const next = newPullRequestHead(root, remote)
  const nextFake = fakeGh({ pr: JSON.parse(prJson(next)) })
  const second = prepareLanding({ root, number: 12, apply: true, gh: nextFake })
  assert.equal(second.prHead, next)
  assert.notEqual(second.landingHead, first.landingHead)
  assert.equal(loadLandings(root).lands['12'].phase, 'prepared')
})

test('reviewed refuses a non-passed record, a dirty checkout and a record tree mismatch', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree, 'in-review')
  assert.throws(() => reviewedLanding({ root, number: 12, apply: true }), /not passed/)
  reviewRecord(root, tree)
  writeFileSync(join(prepared.worktree, 'dirty.txt'), 'dirty\n')
  assert.throws(() => reviewedLanding({ root, number: 12, apply: true }), /not clean/)
  rmSync(join(prepared.worktree, 'dirty.txt'))
  reviewRecord(root, 'f'.repeat(40))
  assert.throws(() => reviewedLanding({ root, number: 12, apply: true }), /does not match/)
})

test('reviewed refuses a moved watch head and a moved landing head', () => {
  const { root, remote } = makeRepo()
  try {
    const { head } = addPullRequest(root, remote)
    const prepared = prepareLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)) }) })
    const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
    reviewRecord(root, tree)
    setWatchHead(root, 'c'.repeat(40))
    assert.throws(() => reviewedLanding({ root, number: 12, apply: true }), /head moved; run prepare again/)
    assert.equal(loadLandings(root).lands['12'].phase, 'prepared')
    setWatchHead(root, head)
    git(prepared.worktree, ['commit', '-q', '--allow-empty', '-m', 'landing head moved'])
    assert.throws(() => reviewedLanding({ root, number: 12, apply: true }), /landing head moved from/)
    assert.equal(loadLandings(root).lands['12'].phase, 'prepared')
  } finally {
    cleanup(root, remote)
  }
})

test('merge re-checks every landing gate after reviewed and never calls gh', () => {
  const cases = [
    { override: { state: 'CLOSED' }, error: /PR #12 is closed/ },
    { override: { isDraft: true }, error: /PR #12 is a draft/ },
    { override: { labels: [{ name: 'owner-review' }] }, error: /no mergeable label/ },
    { override: { baseRefName: 'release' }, error: /targets release, not main/ },
    { override: { files: [{ path: 'README.md' }] }, error: /exactly one active change; found none/ },
    {
      override: {
        files: [
          { path: 'openspec/changes/widget/proposal.md' },
          { path: 'openspec/changes/gadget/proposal.md' },
        ],
      },
      error: /exactly one active change; found widget, gadget/,
    },
    { override: { mergeable: 'CONFLICTING' }, error: /not mergeable: CONFLICTING/ },
    { override: { mergeStateStatus: 'DIRTY' }, error: /merge state is DIRTY/ },
    { override: { mergeStateStatus: 'CONFLICTING' }, error: /merge state is CONFLICTING/ },
    { override: { mergeStateStatus: 'BLOCKED' }, error: /merge state is BLOCKED/ },
    { override: { statusCheckRollup: [{ conclusion: 'FAILURE' }] }, error: /green CI rollup/ },
  ]
  for (const { override, error } of cases) {
    const { root, remote } = makeRepo()
    try {
      const { head } = addPullRequest(root, remote)
      const prepared = prepareLanding({
        root,
        number: 12,
        apply: true,
        gh: fakeGh({ pr: JSON.parse(prJson(head)) }),
      })
      reviewRecord(root, git(prepared.worktree, ['rev-parse', 'HEAD^{tree}']))
      reviewedLanding({ root, number: 12, apply: true })
      const gated = fakeGh({ pr: JSON.parse(prJson(head, 'main', override)) })
      assert.throws(() => mergeLanding({ root, number: 12, apply: true, gh: gated }), error)
      assert.equal(mergeCalls(gated).length, 0)
      assert.equal(loadLandings(root).lands['12'].phase, 'reviewed')
      assert.equal(existsSync(prepared.worktree), true)
    } finally {
      cleanup(root, remote)
    }
  }
})

test('merge refuses a prepared landing and a review record that does not match', () => {
  const { root, remote } = makeRepo()
  try {
    const { head } = addPullRequest(root, remote)
    const prepared = prepareLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)) }) })
    const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
    const unprepared = fakeGh({ pr: JSON.parse(prJson(head)) })
    assert.throws(() => mergeLanding({ root, number: 12, apply: true, gh: unprepared }), /not reviewed/)
    assert.equal(mergeCalls(unprepared).length, 0)
    assert.equal(loadLandings(root).lands['12'].phase, 'prepared')
    reviewRecord(root, tree)
    reviewedLanding({ root, number: 12, apply: true })
    reviewRecord(root, tree, 'in-review')
    const pending = fakeGh({ pr: JSON.parse(prJson(head)) })
    assert.throws(
      () => mergeLanding({ root, number: 12, apply: true, gh: pending }),
      /the pr review state is in-review, not passed/,
    )
    assert.equal(mergeCalls(pending).length, 0)
    assert.equal(loadLandings(root).lands['12'].phase, 'reviewed')
    reviewRecord(root, 'f'.repeat(40))
    const mismatched = fakeGh({ pr: JSON.parse(prJson(head)) })
    assert.throws(() => mergeLanding({ root, number: 12, apply: true, gh: mismatched }), /does not match/)
    assert.equal(mergeCalls(mismatched).length, 0)
    assert.equal(loadLandings(root).lands['12'].phase, 'reviewed')
  } finally {
    cleanup(root, remote)
  }
})

test('merge records failed on a gh merge failure', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  assert.throws(() => mergeLanding({
    root,
    number: 12,
    apply: true,
    gh: fakeGh({ pr: prAtBase(head, prepared.preMergeMain), onMerge: () => { throw new Error('merge refused') } }),
  }), /gh pr merge failed/)
  assert.equal(loadLandings(root).lands['12'].phase, 'failed')
})


test('merge refuses when origin/main moved after prepare', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  writeFileSync(join(root, 'README.md'), 'main moved after prepare\n')
  git(root, ['add', 'README.md'])
  git(root, ['commit', '-qm', 'main moved after prepare'])
  git(root, ['push', '-q', remote, 'main'])
  // A URL push moves refs/remotes/origin/main on some git versions and not on
  // others, so pin the tracking ref to the prepared tip. That keeps the ref
  // stale on every version, like a merge made elsewhere: only GitHub knows
  // that main moved.
  git(root, ['update-ref', 'refs/remotes/origin/main', prepared.preMergeMain])
  assert.equal(git(root, ['rev-parse', 'refs/remotes/origin/main']), prepared.preMergeMain)
  const moved = fakeGh({ pr: prAtBase(head, git(root, ['rev-parse', 'HEAD'])) })
  assert.throws(() => mergeLanding({ root, number: 12, apply: true, gh: moved }), /origin\/main moved; sync and review again/)
  assert.equal(mergeCalls(moved).length, 0)
  assert.equal(loadLandings(root).lands['12'].phase, 'failed')
})

test('merge refuses when GitHub reports a different base tip', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  // Main has not moved: the only differing input is the base tip GitHub names,
  // which the merge-time fetch cannot rewrite.
  const reported = 'c'.repeat(40)
  const stale = fakeGh({ pr: prAtBase(head, reported) })
  assert.throws(
    () => mergeLanding({ root, number: 12, apply: true, gh: stale }),
    new RegExp(`recorded main at ${prepared.preMergeMain}, but GitHub reports ${reported}; run sync and review again`),
  )
  assert.equal(mergeCalls(stale).length, 0)
  assert.equal(loadLandings(root).lands['12'].phase, 'failed')
})

test('merge records failed when the PR head moved after reviewed', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  let merges = 0
  const fake = fakeGh({ pr: JSON.parse(prJson(head)), onMerge: () => { merges += 1 } })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  newPullRequestHead(root, remote)
  assert.throws(() => mergeLanding({ root, number: 12, apply: true, gh: fake }), /head moved/)
  assert.equal(merges, 0)
  assert.equal(loadLandings(root).lands['12'].phase, 'failed')
})

test('merge refuses a moved origin/main even with a stale local branch of that name', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  // Git resolves the short name to this branch before the tracking ref.
  git(root, ['branch', 'origin/main', 'HEAD'])
  writeFileSync(join(root, 'README.md'), 'main moved after prepare\n')
  git(root, ['add', 'README.md'])
  git(root, ['commit', '-qm', 'main moved after prepare'])
  git(root, ['push', '-q', 'origin', 'main'])
  git(root, ['fetch', 'origin', 'main'])
  assert.throws(() => mergeLanding({ root, number: 12, apply: true, gh: fake }), /origin\/main moved/)
  assert.equal(loadLandings(root).lands['12'].phase, 'failed')
})

test('merge names the author update for a fork when origin/main moved', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  advanceMain(root, 'main moved after prepare')
  let merges = 0
  const fork = fakeGh({
    pr: JSON.parse(prJson(head, 'main', { isCrossRepository: true })),
    onMerge: () => { merges += 1 },
  })
  assert.throws(() => mergeLanding({ root, number: 12, apply: true, gh: fork }), /the author must update the branch/)
  assert.equal(merges, 0)
  assert.equal(loadLandings(root).lands['12'].phase, 'failed')
})

test('merge records a head that no longer contains the recorded main', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  advanceMain(root, 'main moved before the synthetic entry')
  git(root, ['fetch', 'origin', 'main'])
  const lands = loadLandings(root)
  lands.lands['12'].preMergeMain = git(root, ['rev-parse', 'origin/main'])
  saveLandings(root, lands)
  let merges = 0
  const gh = fakeGh({ pr: JSON.parse(prJson(head)), onMerge: () => { merges += 1 } })
  assert.throws(() => mergeLanding({ root, number: 12, apply: true, gh }), /behind origin\/main; run sync 12/)
  assert.equal(merges, 0)
  assert.equal(loadLandings(root).lands['12'].phase, 'failed')
})

test('merge passes --match-head-commit with the reviewed pull request head', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)) }) })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  const onMerge = () => {
    git(root, ['push', '-q', 'origin', `${prepared.landingHead}:refs/heads/main`])
  }
  const gh = fakeGh({ pr: prAtBase(head, prepared.preMergeMain), onMerge })
  mergeLanding({ root, number: 12, apply: true, gh })
  const merges = mergeCalls(gh)
  assert.deepEqual(merges, [['pr', 'merge', '12', '--rebase', '--match-head-commit', head]])
  for (const forbidden of ['--admin', '--squash', '--merge', '--force']) {
    assert.equal(merges[0].includes(forbidden), false, `gh pr merge must not pass ${forbidden}`)
  }
})

test('abandon removes only the landing checkout and keeps the watch checkout', () => {
  const { root, remote } = makeRepo()
  const { head, worktree: watchWorktree } = addPullRequest(root, remote)
  mkdirSync(resolvePaths(root).worktrees, { recursive: true })
  git(root, ['worktree', 'add', '--detach', watchWorktree, head])
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  assert.equal(prepared.worktree, join(resolvePaths(root).worktrees, 'pr-12-land'))
  assert.throws(() => reviewedLanding({ root, number: 12, apply: true }), /pr review record/)
  const result = abandonLanding({ root, number: 12, apply: true })
  assert.equal(result.abandoned, 12)
  assert.equal(loadLandings(root).lands['12'], undefined)
  assert.equal(existsSync(prepared.worktree), false)
  const watch = JSON.parse(readFileSync(join(resolvePaths(root).cache, 'state.json'), 'utf8')).prs['12']
  assert.equal(watch.worktree, watchWorktree)
  assert.equal(watch.status, 'commented')
  assert.equal(existsSync(watchWorktree), true)
  assert.equal(git(watchWorktree, ['rev-parse', 'HEAD']), head)
  const again = prepareLanding({ root, number: 12, apply: true, gh: fake })
  assert.equal(again.worktree, prepared.worktree)
  assert.equal(again.phase, 'prepared')
  assert.equal(existsSync(again.worktree), true)
})

test('prepare rebuilds a landing recorded on the watch checkout without deleting it', () => {
  const { root, remote } = makeRepo()
  const { head, worktree } = addPullRequest(root, remote)
  mkdirSync(resolvePaths(root).worktrees, { recursive: true })
  git(root, ['worktree', 'add', '--detach', worktree, head])
  git(worktree, ['switch', '-C', 'pr-land/12', head])
  saveLandings(root, {
    schemaVersion: 1,
    lands: {
      12: {
        number: 12,
        change: 'widget',
        prHead: head,
        landingBranch: 'pr-land/12',
        worktree,
        landingHead: head,
        phase: 'prepared',
        merged: false,
        mergedHead: null,
      },
    },
  })
  const rebuilt = prepareLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)) }) })
  assert.equal(rebuilt.worktree, join(resolvePaths(root).worktrees, 'pr-12-land'))
  assert.equal(loadLandings(root).lands['12'].worktree, rebuilt.worktree)
  assert.equal(existsSync(worktree), true)
  assert.equal(git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD']), 'HEAD')
  assert.equal(git(rebuilt.worktree, ['rev-parse', '--abbrev-ref', 'HEAD']), 'pr-land/12')
})

test('prepare refuses a previous landing checkout with local changes', () => {
  const { root, remote } = makeRepo()
  const { head, worktree } = addPullRequest(root, remote)
  mkdirSync(resolvePaths(root).worktrees, { recursive: true })
  git(root, ['worktree', 'add', '--detach', worktree, head])
  git(worktree, ['switch', '-C', 'pr-land/12', head])
  writeFileSync(join(worktree, 'dirty.txt'), 'dirty\n')
  saveLandings(root, {
    schemaVersion: 1,
    lands: { 12: { number: 12, change: 'widget', prHead: head, landingBranch: 'pr-land/12', worktree, landingHead: head, phase: 'prepared', merged: false, mergedHead: null } },
  })
  assert.throws(
    () => prepareLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)) }) }),
    /has local changes/,
  )
  assert.equal(loadLandings(root).lands['12'].worktree, worktree)
  assert.equal(existsSync(join(worktree, 'dirty.txt')), true)
  assert.equal(existsSync(join(resolvePaths(root).worktrees, 'pr-12-land')), false)
})

test('abandon names an unreadable previous checkout instead of calling it dirty', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const stray = join(tempDir('dsh-pr-review-land-stray-'), 'pr-12')
  mkdirSync(stray, { recursive: true })
  saveLandings(root, {
    schemaVersion: 1,
    lands: { 12: { number: 12, change: 'widget', prHead: head, landingBranch: 'pr-land/12', worktree: stray, landingHead: head, phase: 'prepared', merged: false, mergedHead: null } },
  })
  assert.throws(() => abandonLanding({ root, number: 12, apply: true }), /not a readable git checkout/)
  assert.equal(loadLandings(root).lands['12'].worktree, stray)
})

test('abandon drops a landing whose previous checkout is gone', () => {
  const { root, remote } = makeRepo()
  const { head, worktree } = addPullRequest(root, remote)
  saveLandings(root, {
    schemaVersion: 1,
    lands: { 12: { number: 12, change: 'widget', prHead: head, landingBranch: 'pr-land/12', worktree, landingHead: head, phase: 'prepared', merged: false, mergedHead: null } },
  })
  assert.deepEqual(abandonLanding({ root, number: 12, apply: true }), { abandoned: 12 })
  assert.equal(loadLandings(root).lands['12'], undefined)
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)) }) })
  git(root, ['worktree', 'remove', '--force', prepared.worktree])
  assert.deepEqual(abandonLanding({ root, number: 12, apply: true }), { abandoned: 12 })
  assert.equal(loadLandings(root).lands['12'], undefined)
})

test('state --forget keeps a shared checkout an older landing recorded', () => {
  const { root, remote } = makeRepo()
  const { head, worktree } = addPullRequest(root, remote)
  mkdirSync(resolvePaths(root).worktrees, { recursive: true })
  git(root, ['worktree', 'add', '--detach', worktree, head])
  git(worktree, ['switch', '-C', 'pr-land/12', head])
  saveLandings(root, {
    schemaVersion: 1,
    lands: { 12: { number: 12, change: 'widget', prHead: head, landingBranch: 'pr-land/12', worktree, landingHead: head, phase: 'blocked', merged: false, mergedHead: null } },
  })
  assert.deepEqual(stateLanding({ root, number: 12, forget: true, apply: true }), { forgotten: 12 })
  assert.equal(loadLandings(root).lands['12'], undefined)
  assert.equal(existsSync(worktree), true)
  assert.equal(git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD']), 'HEAD')
  assert.equal(git(root, ['branch', '--list', 'pr-land/12']).trim(), '')
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)) }) })
  assert.equal(prepared.worktree, join(resolvePaths(root).worktrees, 'pr-12-land'))
  assert.equal(git(prepared.worktree, ['rev-parse', '--abbrev-ref', 'HEAD']), 'pr-land/12')
})

test('state --forget removes an owned landing checkout and keeps the watch checkout', () => {
  const { root, remote } = makeRepo()
  const { head, worktree: watchWorktree } = addPullRequest(root, remote)
  const paths = resolvePaths(root)
  mkdirSync(paths.worktrees, { recursive: true })
  git(root, ['worktree', 'add', '--detach', watchWorktree, head])
  const landingWorktree = join(paths.worktrees, 'pr-12-land')
  git(root, ['worktree', 'add', '-q', landingWorktree, '-b', 'pr-land/12', head])
  saveLandings(root, {
    schemaVersion: 1,
    lands: {
      12: {
        number: 12,
        change: 'widget',
        prHead: head,
        landingBranch: 'pr-land/12',
        worktree: landingWorktree,
        landingHead: head,
        phase: 'pushed',
        merged: true,
        mergedHead: head,
        pushedHead: head,
      },
    },
  })
  assert.deepEqual(stateLanding({ root, number: 12, forget: true, apply: true }), { forgotten: 12 })
  assert.equal(loadLandings(root).lands['12'], undefined)
  assert.equal(existsSync(landingWorktree), false, 'the owned landing checkout is still on disk')
  assert.equal(git(root, ['branch', '--list', 'pr-land/12']).trim(), '', 'the landing branch survived the forget')
  assert.equal(existsSync(watchWorktree), true, 'the forget removed the watch checkout')
  assert.equal(loadState(root).prs['12'].worktree, watchWorktree)
})

test('state --forget reports a landing branch that is checked out elsewhere', () => {
  const { root, remote } = makeRepo()
  const { head, worktree } = addPullRequest(root, remote)
  mkdirSync(resolvePaths(root).worktrees, { recursive: true })
  git(root, ['worktree', 'add', '--detach', worktree, head])
  git(root, ['worktree', 'add', '-q', join(resolvePaths(root).worktrees, 'pr-13'), '-b', 'pr-land/12', head])
  saveLandings(root, {
    schemaVersion: 1,
    lands: { 12: { number: 12, change: 'widget', prHead: head, landingBranch: 'pr-land/12', worktree, landingHead: head, phase: 'blocked', merged: false, mergedHead: null } },
  })
  assert.throws(
    () => stateLanding({ root, number: 12, forget: true, apply: true }),
    /failed to delete the landing branch pr-land\/12/,
  )
  assert.equal(loadLandings(root).lands['12'].number, 12)
})

test('finish removes a shared checkout only after the merge', () => {
  const { root, remote } = makeRepo()
  const { head, worktree } = addPullRequest(root, remote)
  git(root, ['mv', 'openspec/changes/widget', 'openspec/changes/archive/2026-01-01-widget'])
  git(root, ['commit', '-qm', 'archive widget'])
  git(root, ['push', '-q', 'origin', 'main'])
  const mainHead = git(root, ['rev-parse', 'HEAD'])
  mkdirSync(resolvePaths(root).worktrees, { recursive: true })
  git(root, ['worktree', 'add', '--detach', worktree, head])
  git(worktree, ['switch', '-C', 'pr-land/12', head])
  saveLandings(root, {
    schemaVersion: 1,
    lands: {
      12: {
        number: 12,
        change: 'widget',
        prHead: head,
        preMergeMain: head,
        landingBranch: 'pr-land/12',
        worktree,
        landingHead: head,
        reviewedTree: null,
        mergedHead: head,
        archiveCommit: mainHead,
        pushedHead: mainHead,
        merged: true,
        phase: 'pushed',
        error: null,
        attempts: 0,
      },
    },
  })
  assert.equal(git(root, ['rev-parse', '--verify', 'pr-land/12']), head)
  const manifest = finishLanding({ root, number: 12, apply: true })
  assert.equal(manifest.pushedHead, mainHead)
  assert.equal(existsSync(worktree), false)
  assert.equal(git(root, ['branch', '--list', 'pr-land/12']).trim(), '')
  assert.equal(loadLandings(root).lands['12'], undefined)
})


test('abandon refuses a post-merge landing and keeps its checkout', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  const onMerge = () => {
    git(root, ['push', '-q', 'origin', `${prepared.landingHead}:refs/heads/main`])
  }
  mergeLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: prAtBase(head, prepared.preMergeMain), onMerge }) })
  assert.throws(() => abandonLanding({ root, number: 12, apply: true }), /already merged|pre-merge|archive-pending/)
  assert.equal(loadLandings(root).lands['12'].phase, 'archive-pending')
  assert.equal(existsSync(prepared.worktree), true)
})

test('archive and push failures keep retryable phases', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  const onMerge = () => {
    git(root, ['push', '-q', 'origin', `${prepared.landingHead}:refs/heads/main`])
  }
  mergeLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: prAtBase(head, prepared.preMergeMain), onMerge }) })
  assert.throws(() => archiveLanding({ root, number: 12, apply: true }), /archive failed/)
  assert.equal(loadLandings(root).lands['12'].phase, 'archive-failed')
  renameSync(join(root, 'openspec/changes/widget'), join(root, 'openspec/changes/archive/2026-01-01-widget'))
  archiveLanding({ root, number: 12, apply: true })
  assert.equal(loadLandings(root).lands['12'].phase, 'archived')
  assert.throws(() => pushLanding({ root, number: 12, apply: true }), /push failed/)
  assert.equal(loadLandings(root).lands['12'].phase, 'push-pending')
  git(root, ['push', '-q', 'origin', 'main'])
  pushLanding({ root, number: 12, apply: true })
})


test('a diverged local main records main-sync-failed without a second merge', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  writeFileSync(join(root, 'README.md'), 'local main diverged\n')
  git(root, ['add', 'README.md'])
  git(root, ['commit', '-qm', 'local main diverged'])
  let merges = 0
  const onMerge = () => {
    merges += 1
    git(root, ['push', '-q', 'origin', `${prepared.landingHead}:refs/heads/main`])
  }
  assert.throws(() => mergeLanding({
    root,
    number: 12,
    apply: true,
    gh: fakeGh({ pr: prAtBase(head, prepared.preMergeMain), onMerge }),
  }), /merged on GitHub but local main|Align local main/)
  const entry = loadLandings(root).lands['12']
  assert.equal(entry.phase, 'main-sync-failed')
  assert.equal(entry.merged, true)
  assert.match(entry.error, /Align local main with origin\/main/)
  assert.match(entry.error, /do not review again/)
  assert.throws(() => mergeLanding({
    root,
    number: 12,
    apply: true,
    gh: () => { throw new Error('gh must not be called') },
  }), /merged on GitHub but local main|Align local main/)
  assert.equal(merges, 1)
  assert.equal(loadLandings(root).lands['12'].phase, 'main-sync-failed')
})

test('an unpushed local main commit blocks archive, abandon and candidates until main is synced', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  writeFileSync(join(root, 'unpushed.txt'), 'unpushed local work\n')
  git(root, ['add', 'unpushed.txt'])
  git(root, ['commit', '-qm', 'unpushed local main commit'])
  let merges = 0
  const onMerge = () => {
    merges += 1
    git(root, ['push', '-q', 'origin', `${prepared.landingHead}:refs/heads/main`])
  }
  assert.throws(() => mergeLanding({
    root,
    number: 12,
    apply: true,
    gh: fakeGh({ pr: JSON.parse(prJson(head)), onMerge }),
  }), /merged on GitHub but local main/)
  assert.equal(loadLandings(root).lands['12'].phase, 'main-sync-failed')
  assert.throws(() => archiveLanding({ root, number: 12, apply: true }), /main-sync-failed, not archive-pending/)
  assert.throws(() => abandonLanding({ root, number: 12, apply: true }), /only a pre-merge landing/)
  const listed = listLandingCandidates({
    root,
    gh: fakeGh({ pr: JSON.parse(prJson(head)), list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }] }),
  })
  assert.deepEqual(listed.candidates, [])
  // The unpushed local main commit refuses the whole listing before any entry is evaluated.
  assert.match(listed.blocked, /local main leads origin\/main/)
  git(root, ['fetch', '-q', 'origin', 'main'])
  git(root, ['reset', '-q', '--hard', 'origin/main'])
  const refusedListing = listLandingCandidates({
    root,
    gh: fakeGh({ pr: JSON.parse(prJson(head)), list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }] }),
  })
  assert.equal(refusedListing.blocked, undefined)
  assert.deepEqual(refusedListing.candidates, [])
  assert.deepEqual(refusedListing.refused.map((entry) => entry.number), [12])
  assert.match(refusedListing.refused[0].reason, /already landing in phase main-sync-failed/)
  const merged = mergeLanding({
    root,
    number: 12,
    apply: true,
    gh: () => { throw new Error('gh must not be called') },
  })
  assert.equal(merged.phase, 'archive-pending')
  assert.equal(merged.mergedHead, git(remote, ['rev-parse', 'refs/heads/main']))
  assert.equal(merges, 1)
})

test('a tree-mismatch landing rethrows without a second merge', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  assert.throws(() => mergeLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: prAtBase(head, prepared.preMergeMain) }) }), /tree|differs/)
  assert.throws(() => mergeLanding({
    root,
    number: 12,
    apply: true,
    gh: () => { throw new Error('gh must not be called') },
  }), /tree|differs/)
  assert.equal(loadLandings(root).lands['12'].phase, 'tree-mismatch')
})

test('merge verifies the merged tree and archive/push/finish complete the landing', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  const onMerge = () => {
    git(root, ['push', '-q', 'origin', `${prepared.landingHead}:refs/heads/main`])
  }
  const merged = mergeLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: prAtBase(head, prepared.preMergeMain), onMerge }) })
  assert.equal(merged.phase, 'archive-pending')
  assert.equal(merged.reviewedTree, tree)
  assert.equal(mergeLanding({ root, number: 12, apply: true, gh: () => { throw new Error('must not merge twice') } }).phase, 'archive-pending')
  assert.throws(() => archiveLanding({ root, number: 12, apply: true }), /still active/)
  renameSync(join(root, 'openspec/changes/widget'), join(root, 'openspec/changes/archive/2026-01-01-widget'))
  archiveLanding({ root, number: 12, apply: true })
  assert.throws(() => pushLanding({ root, number: 12, apply: true }), /not pushed/)
  git(root, ['push', '-q', 'origin', 'main'])
  const pushed = pushLanding({ root, number: 12, apply: true })
  assert.equal(pushed.phase, 'pushed')
  const manifest = finishLanding({ root, number: 12, apply: true })
  assert.equal(manifest.change, 'widget')
  assert.equal(existsSync(prepared.worktree), false)
  assert.equal(git(root, ['branch', '--list', 'pr-land/12']), '')
  assert.equal(loadLandings(root).lands['12'], undefined)
})

test('a failed finish keeps the pushed landing retryable and does not block another landing', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  const onMerge = () => {
    git(root, ['push', '-q', 'origin', `${prepared.landingHead}:refs/heads/main`])
  }
  mergeLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)), onMerge }) })
  renameSync(join(root, 'openspec/changes/widget'), join(root, 'openspec/changes/archive/2026-01-01-widget'))
  archiveLanding({ root, number: 12, apply: true })
  git(root, ['push', '-q', 'origin', 'main'])
  pushLanding({ root, number: 12, apply: true })
  const pushedMain = git(remote, ['rev-parse', 'main'])

  // A foreign apply state makes forgetPullRequest refuse after main is pushed.
  const foreign = join(resolvePaths(root).commonDir, 'openspec-flow', 'apply', 'foreign.json')
  mkdirSync(dirname(foreign), { recursive: true })
  writeFileSync(foreign, `${JSON.stringify({ change: 'widget', worktree: join(root, 'elsewhere') })}\n`)
  assert.throws(() => finishLanding({ root, number: 12, apply: true }), /apply state .* names/)
  assert.equal(loadLandings(root).lands['12'].phase, 'pushed')

  // The failed finish still wrote the manifest for the pushed head.
  const failedMergedHead = loadLandings(root).lands['12'].mergedHead
  const written = JSON.parse(readFileSync(join(resolvePaths(root).cache, 'landings', `pr-12-${failedMergedHead}.json`), 'utf8'))
  assert.equal(written.pushedHead, pushedMain)
  assert.equal(written.mergedHead, failedMergedHead)


  // A pushed landing only awaits its cleanup, so the next PR is not blocked.
  const state = JSON.parse(readFileSync(join(resolvePaths(root).cache, 'state.json'), 'utf8'))
  git(root, ['checkout', '-q', '-b', 'pr-13', 'main'])
  writeFileSync(join(root, 'gadget.txt'), 'gadget\n')
  git(root, ['add', 'gadget.txt'])
  git(root, ['commit', '-qm', 'gadget change'])
  const nextHead = git(root, ['rev-parse', 'HEAD'])
  git(root, ['push', '-q', 'origin', 'HEAD:refs/pull/13/head'])
  git(root, ['checkout', '-q', 'main'])
  state.prs['13'] = {
    number: 13,
    head: nextHead,
    base: git(root, ['merge-base', 'origin/main', nextHead]),
    baseTip: git(root, ['rev-parse', 'origin/main']),
    change: 'gadget',
    worktree: join(resolvePaths(root).worktrees, 'pr-13'),
    round: 1,
    status: 'commented',
    error: null,
    commentId: 'https://example.test/comment/13',
    updatedAt: new Date().toISOString(),
  }
  saveState(root, state)
  const nextPr = {
    ...JSON.parse(prJson(nextHead)),
    number: 13,
    files: [{ path: 'openspec/changes/gadget/proposal.md' }, { path: 'gadget.txt' }],
    comments: [{ author: { login: LOGIN }, body: `## Apply review\n\n**Review result:** passed\n\n<!-- pr-review: pr=13 head=${nextHead} round=1 format=2 -->` }],
  }
  const nextGh = fakeGh({ pr: nextPr, list: [{ number: 13, labels: [{ name: LANDING_LABEL }] }] })
  assert.doesNotThrow(() => assertSingleLanding(loadLandings(root), 13))
  assert.deepEqual(listLandingCandidates({ root, gh: nextGh }).candidates.map((item) => item.number), [13])
  assert.equal(prepareLanding({ root, number: 13, apply: true, gh: nextGh }).phase, 'prepared')

  // The cleanup is retryable and never pushes again.
  rmSync(foreign)
  const manifest = finishLanding({ root, number: 12, apply: true })
  assert.equal(manifest.pushedHead, pushedMain)
  assert.equal(git(remote, ['rev-parse', 'main']), pushedMain)
  assert.equal(git(root, ['rev-parse', 'origin/main']), pushedMain)
  assert.equal(loadLandings(root).lands['12'], undefined)
})

/** Land PR 12 through merge, archive and push, returning the pushed main head. */
function landedAndPushed() {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)) }) })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  const onMerge = () => {
    git(root, ['push', '-q', 'origin', `${prepared.landingHead}:refs/heads/main`])
  }
  mergeLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)), onMerge }) })
  renameSync(join(root, 'openspec/changes/widget'), join(root, 'openspec/changes/archive/2026-01-01-widget'))
  archiveLanding({ root, number: 12, apply: true })
  git(root, ['push', '-q', 'origin', 'main'])
  pushLanding({ root, number: 12, apply: true })
  return { root, remote, pushedMain: git(remote, ['rev-parse', 'main']) }
}

test('finish accepts a main that advanced past the pushed head', () => {
  const { root } = landedAndPushed()
  const pushedHead = loadLandings(root).lands['12'].pushedHead
  // A second landing merges and pushes while the first cleanup is still pending.
  git(root, ['checkout', '-q', '-b', 'later'])
  writeFileSync(join(root, 'gadget.txt'), 'gadget\n')
  git(root, ['add', 'gadget.txt'])
  git(root, ['commit', '-qm', 'gadget change'])
  git(root, ['checkout', '-q', 'main'])
  git(root, ['merge', '-q', '--ff-only', 'later'])
  git(root, ['push', '-q', 'origin', 'main'])
  const manifest = finishLanding({ root, number: 12, apply: true })
  assert.equal(manifest.pushedHead, pushedHead)
  assert.equal(loadLandings(root).lands['12'], undefined)
})

test('finish refuses a pushed head that neither HEAD nor origin/main contains', () => {
  const { root } = landedAndPushed()
  const pushedHead = loadLandings(root).lands['12'].pushedHead
  git(root, ['reset', '-q', '--hard', `${pushedHead}~1`])
  git(root, ['push', '-q', '--force', 'origin', 'HEAD:refs/heads/main'])
  assert.throws(() => finishLanding({ root, number: 12, apply: true }), /state --forget 12 --apply/)
  assert.equal(loadLandings(root).lands['12'].phase, 'pushed')
})

test('archive refuses an archive commit that is not HEAD', () => {
  const { root, remote } = makeRepo()
  try {
    const { head } = addPullRequest(root, remote)
    const prepared = prepareLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)) }) })
    reviewRecord(root, git(prepared.worktree, ['rev-parse', 'HEAD^{tree}']))
    reviewedLanding({ root, number: 12, apply: true })
    const onMerge = () => { git(root, ['push', '-q', 'origin', `${prepared.landingHead}:refs/heads/main`]) }
    mergeLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)), onMerge }) })
    git(root, ['mv', 'openspec/changes/widget', 'openspec/changes/archive/2026-01-01-widget'])
    git(root, ['commit', '-qm', 'archive widget'])
    assert.throws(
      () => archiveLanding({ root, number: 12, apply: true, commit: prepared.landingHead }),
      /is not HEAD/,
    )
    assert.equal(loadLandings(root).lands['12'].phase, 'archive-failed')
    assert.equal(archiveLanding({ root, number: 12, apply: true, commit: git(root, ['rev-parse', 'HEAD']) }).phase, 'archived')
  } finally {
    cleanup(root, remote)
  }
})

test('merge refuses a tree mismatch after the PR is merged', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
  const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
  reviewRecord(root, tree)
  reviewedLanding({ root, number: 12, apply: true })
  assert.throws(() => mergeLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: prAtBase(head, prepared.preMergeMain) }) }), /tree|differs/)
  assert.equal(loadLandings(root).lands['12'].phase, 'tree-mismatch')
})

test('archive and push refuse before the prior phase is complete', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  prepareLanding({ root, number: 12, apply: true, gh: fake })
  assert.throws(() => archiveLanding({ root, number: 12, apply: true }), /phase is prepared/)
  assert.throws(() => pushLanding({ root, number: 12, apply: true }), /phase is prepared/)
})

test('candidates lists a labeled, commented pull request without writing state', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const stateFile = join(resolvePaths(root).cache, 'state.json')
  const beforeState = readFileSync(stateFile, 'utf8')
  const fake = fakeGh({
    pr: JSON.parse(prJson(head)),
    list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }],
  })
  const result = listLandingCandidates({ root, gh: fake })
  assert.equal(result.blocked, undefined)
  assert.deepEqual(result.candidates, [{
    number: 12,
    head,
    change: 'widget',
    base: 'main',
    behind: true,
    sameRepository: true,
    syncable: true,
  }])
  assert.deepEqual(result.refused, [])
  assert.equal(readFileSync(stateFile, 'utf8'), beforeState)
  assert.equal(existsSync(join(resolvePaths(root).cache, 'landings.json')), false)
})

test('candidates asks gh for mergeable-labeled pull requests within one cap', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const inner = fakeGh({
    pr: JSON.parse(prJson(head)),
    list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }],
  })
  const calls = []
  const fake = (args, cwd) => {
    calls.push(args)
    return inner(args, cwd)
  }
  const result = listLandingCandidates({ root, gh: fake })
  const listing = calls.find((args) => args[0] === 'pr' && args[1] === 'list')
  assert.deepEqual(listing, [
    'pr', 'list', '--state', 'open', '--label', LANDING_LABEL, '--limit', String(PR_LIST_LIMIT), '--json', 'number,labels',
  ])
  assert.equal(listing.includes('--search'), false)
  assert.equal(result.candidates.length, 1)
  assert.equal(result.truncated, undefined)
})

test('candidates reports the listing cap instead of dropping older pull requests', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const list = Array.from({ length: PR_LIST_LIMIT }, (_, index) => ({ number: 100 + index, labels: [{ name: 'other' }] }))
  const result = listLandingCandidates({ root, gh: fakeGh({ pr: JSON.parse(prJson(head)), list }) })
  assert.deepEqual(result.candidates, [])
  assert.equal(result.refused.length, PR_LIST_LIMIT)
  assert.match(result.truncated, new RegExp(`returned ${PR_LIST_LIMIT} open pull requests labeled ${LANDING_LABEL}`))
  assert.match(result.truncated, /older labeled pull requests may be missing/)
})

test('candidates refuses a behind fork entry for author update', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const result = listLandingCandidates({
    root,
    gh: fakeGh({
      pr: JSON.parse(prJson(head, 'main', { isCrossRepository: true })),
      list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }],
    }),
  })
  assert.deepEqual(result.candidates, [])
  assert.match(result.refused[0].reason, /author must update the branch/)
})

function advanceMain(root, line = 'main moved') {
  writeFileSync(join(root, 'README.md'), `${line}\n`)
  git(root, ['add', 'README.md'])
  git(root, ['commit', '-qm', line])
  git(root, ['push', '-q', 'origin', 'main'])
}

function syncGh(pr, { newHead = 'e'.repeat(40), failApi = false, pollHead } = {}) {
  let updated = false
  const calls = []
  const runner = (args) => {
    calls.push(args)
    if (args[0] === 'api' && args[1] === 'user') return LOGIN
    if (args[0] === 'api') {
      if (failApi) throw new Error('update rejected')
      updated = true
      return '{}'
    }
    if (args[0] === 'pr' && args[1] === 'view' && args[4] === 'headRefOid') {
      return JSON.stringify({ headRefOid: pollHead ?? (updated ? newHead : pr.headRefOid) })
    }
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify(pr)
    throw new Error(`unexpected gh ${args.join(' ')}`)
  }
  runner.calls = calls
  return runner
}

test('sync is a dry run by default and reports the behind head', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  advanceMain(root)
  const gh = syncGh(JSON.parse(prJson(head)))
  const result = syncLanding({ root, number: 12, gh })
  assert.equal(result.dryRun, true)
  assert.equal(result.head, head)
  assert.equal(result.branch, 'pr-branch')
  assert.equal(gh.calls.some((args) => args[0] === 'api' && args[1] !== 'user'), false)
  assert.equal(existsSync(join(resolvePaths(root).cache, 'landings.json')), false)
})

test('sync updates a behind same-repository branch and records the heads', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  advanceMain(root)
  const newHead = 'e'.repeat(40)
  const gh = syncGh(JSON.parse(prJson(head)), { newHead })
  const result = syncLanding({ root, number: 12, apply: true, gh, pollAttempts: 2, pollIntervalMs: 0 })
  assert.equal(result.previousHead, head)
  assert.equal(result.newHead, newHead)
  const updateCall = gh.calls.find((args) => args[0] === 'api' && args[1] === '--method')
  assert.equal(updateCall[2], 'PUT')
  assert.match(updateCall[3], /\/pulls\/12\/update-branch$/)
  assert.equal(updateCall[5], `expected_head_sha=${head}`)
  const landings = loadLandings(root)
  assert.equal(landings.lands['12'], undefined)
  assert.deepEqual(landings.syncs['12'], {
    previousHead: head,
    newHead,
    at: landings.syncs['12'].at,
  })
})

test('sync refuses a fork branch, a missing label, a conflict and an open landing', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  advanceMain(root)
  const landingsFile = join(resolvePaths(root).cache, 'landings.json')
  assert.throws(() => syncLanding({
    root,
    number: 12,
    gh: syncGh(JSON.parse(prJson(head, 'main', { isCrossRepository: true }))),
  }), /cross-repository/)
  assert.equal(existsSync(landingsFile), false)
  assert.throws(() => syncLanding({
    root,
    number: 12,
    gh: syncGh(JSON.parse(prJson(head, 'main', { labels: [] }))),
  }), /no mergeable label/)
  assert.equal(existsSync(landingsFile), false)
  assert.throws(() => syncLanding({
    root,
    number: 12,
    gh: syncGh(JSON.parse(prJson(head, 'main', { mergeable: 'CONFLICTING' }))),
  }), /not mergeable/)
  assert.equal(existsSync(landingsFile), false)
  saveLandings(root, { schemaVersion: 1, lands: { 12: { phase: 'prepared' } }, syncs: {} })
  const before = readFileSync(landingsFile, 'utf8')
  assert.throws(() => syncLanding({ root, number: 12, gh: syncGh(JSON.parse(prJson(head))) }), /already landing/)
  assert.equal(readFileSync(landingsFile, 'utf8'), before)
})

test('sync refuses a head that already contains main', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  assert.throws(() => syncLanding({ root, number: 12, gh: syncGh(JSON.parse(prJson(head))) }), /already contains origin\/main/)
})

test('candidates reports an up-to-date same-repository candidate as not syncable', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const result = listLandingCandidates({
    root,
    gh: fakeGh({
      pr: JSON.parse(prJson(head, 'main', { mergeStateStatus: 'CLEAN' })),
      list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }],
    }),
  })
  assert.deepEqual(result.candidates, [{
    number: 12,
    head,
    change: 'widget',
    base: 'main',
    behind: false,
    sameRepository: true,
    syncable: false,
  }])
})

test('plan names the author update for a behind fork head', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  advanceMain(root)
  assert.throws(() => planLanding({
    root,
    number: 12,
    gh: fakeGh({ pr: JSON.parse(prJson(head, 'main', { isCrossRepository: true })) }),
  }), /author must update the branch/)
})

test('sync refuses a stale head and an update-branch rejection', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  advanceMain(root)
  const moved = JSON.parse(prJson(head))
  const movedHead = newPullRequestHead(root, remote)
  assert.throws(() => syncLanding({ root, number: 12, gh: syncGh(moved) }), /moved from .* to .*; retry/)
  assert.throws(() => syncLanding({
    root,
    number: 12,
    apply: true,
    gh: syncGh(JSON.parse(prJson(movedHead)), { failApi: true }),
  }), /update-branch failed/)
})

test('sync reports a head that never changes', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  advanceMain(root)
  const pr = JSON.parse(prJson(head))
  assert.throws(() => syncLanding({
    root,
    number: 12,
    apply: true,
    gh: syncGh(pr, { pollHead: head }),
    pollAttempts: 2,
    pollIntervalMs: 0,
  }), /request for PR #12 was accepted but the head did not change within/)
  assert.equal(loadLandings(root).syncs, undefined)
})

test('candidates refuses a label removed between the listing and the gate check', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const pr = JSON.parse(prJson(head))
  const unlabeled = listLandingCandidates({
    root,
    gh: fakeGh({ pr, list: [{ number: 12, labels: [{ name: 'other' }] }] }),
  })
  assert.deepEqual(unlabeled.candidates, [])
  assert.match(unlabeled.refused[0].reason, /no mergeable label/)
})

test('candidates reports nothing for a pull request the labeled listing omits', () => {
  const { root, remote } = makeRepo()
  addPullRequest(root, remote)
  const result = listLandingCandidates({ root, gh: fakeGh({ pr: {}, list: [] }) })
  assert.deepEqual(result.candidates, [])
  assert.deepEqual(result.refused, [])
})

test('candidates refuses a mismatched watch entry', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const pr = JSON.parse(prJson(head))

  const state = JSON.parse(readFileSync(join(resolvePaths(root).cache, 'state.json'), 'utf8'))
  state.prs['12'].status = 'prepared'
  saveState(root, state)
  const stale = listLandingCandidates({
    root,
    gh: fakeGh({ pr, list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }] }),
  })
  assert.equal(stale.candidates.length, 0)
  assert.match(stale.refused[0].reason, /not commented/)
})

test('candidates reports a dirty main worktree once and lists nothing', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  writeFileSync(join(root, 'untracked.txt'), 'dirty\n')
  const result = listLandingCandidates({
    root,
    gh: fakeGh({ pr: JSON.parse(prJson(head)), list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }] }),
  })
  assert.deepEqual(result.candidates, [])
  assert.match(result.blocked, /clean main worktree/)
})

test('candidates refuses a landing recorded blocked', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({
    pr: JSON.parse(prJson(head)),
    list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }],
  })
  const lands = loadLandings(root)
  lands.lands['12'] = { number: 12, change: 'add-theme', phase: 'blocked', error: 'rebase conflict in feature.txt' }
  saveLandings(root, lands)
  const result = listLandingCandidates({ root, gh: fake })
  assert.deepEqual(result.candidates, [])
  assert.equal(result.refused.length, 1)
  assert.equal(result.refused[0].number, 12)
  assert.match(result.refused[0].reason, /blocked/)
  assert.match(result.refused[0].reason, /rebase conflict/)
  assert.match(result.refused[0].reason, /prepare 12 --apply/)
  assert.match(result.refused[0].reason, /mergeable label/)
})

test('a tree-mismatch refusal names the forget recovery and never abandon', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({
    pr: JSON.parse(prJson(head)),
    list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }],
  })
  const lands = loadLandings(root)
  lands.lands['12'] = { number: 12, change: 'add-theme', phase: 'tree-mismatch', error: 'merged tree differs' }
  saveLandings(root, lands)
  const result = listLandingCandidates({ root, gh: fake })
  assert.deepEqual(result.candidates, [])
  assert.equal(result.refused.length, 1)
  assert.match(result.refused[0].reason, /tree-mismatch: merged tree differs/)
  assert.match(result.refused[0].reason, /state --forget 12 --apply/)
  assert.doesNotMatch(result.refused[0].reason, /abandon/)
})

test('a pushed refusal names finish and never abandon', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({
    pr: JSON.parse(prJson(head)),
    list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }],
  })
  saveLandings(root, { schemaVersion: 1, lands: { 12: { number: 12, change: 'add-theme', phase: 'pushed', error: 'checkout cleanup failed' } } })
  const result = listLandingCandidates({ root, gh: fake })
  assert.deepEqual(result.candidates, [])
  assert.equal(result.refused.length, 1)
  assert.match(result.refused[0].reason, /pushed: checkout cleanup failed/)
  assert.match(result.refused[0].reason, /finish 12 --apply/)
  assert.doesNotMatch(result.refused[0].reason, /abandon/)
})

test('candidates omits a review-failed landing and another unfinished landing', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({
    pr: JSON.parse(prJson(head)),
    list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }],
  })
  saveLandings(root, { schemaVersion: 1, lands: { 12: { number: 12, phase: REVIEW_FAILED_PHASE, error: 'reviewer gone' } } })
  const own = listLandingCandidates({ root, gh: fake })
  assert.deepEqual(own.candidates, [])
  assert.match(own.refused[0].reason, /review-failed: reviewer gone/)
  assert.doesNotMatch(own.refused[0].reason, /abandon 12 --apply/)

  saveLandings(root, { schemaVersion: 1, lands: { 2: { number: 2, phase: 'prepared' } } })
  const other = listLandingCandidates({ root, gh: fake })
  assert.deepEqual(other.candidates, [])
  assert.match(other.refused[0].reason, /already landing in phase prepared/)
})

test('candidates reports a label-removed review-failed landing and its recovery command', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const paths = resolvePaths(root)
  const worktree = join(paths.worktrees, 'pr-12-land')
  mkdirSync(paths.worktrees, { recursive: true })
  git(root, ['worktree', 'add', '--detach', worktree, head])
  saveLandings(root, {
    schemaVersion: 1,
    lands: { 12: { number: 12, phase: REVIEW_FAILED_PHASE, error: 'reviewer gone', worktree, landingBranch: 'pr-land/12', merged: false, mergedHead: null } },
  })
  const fake = fakeGh({ pr: JSON.parse(prJson(head)), list: [{ number: 12, labels: [] }] })
  const refused = listLandingCandidates({ root, gh: fake })
  assert.deepEqual(refused.candidates, [])
  assert.match(refused.refused[0].reason, /review-failed: reviewer gone/)
  assert.match(refused.refused[0].reason, /no mergeable label/)
  assert.match(refused.refused[0].reason, /abandon 12 --apply/)

  assert.deepEqual(abandonLanding({ root, number: 12, apply: true }), { abandoned: 12 })
  assert.equal(loadLandings(root).lands['12'], undefined)
  assert.equal(existsSync(worktree), false)
  const after = listLandingCandidates({ root, gh: fake })
  assert.match(after.refused[0].reason, /no mergeable label/)
  assert.doesNotMatch(after.refused[0].reason, /review-failed/)

  saveLandings(root, { schemaVersion: 1, lands: { 12: { number: 12, phase: REVIEW_FAILED_PHASE, merged: false, mergedHead: null } } })
  assert.match(listLandingCandidates({ root, gh: fake }).refused[0].reason, /no error recorded/)
})

test('clearing a review-failed landing unblocks another pull request prepare', () => {
  const { root, remote } = makeRepo()
  addPullRequest(root, remote)
  git(root, ['checkout', '-q', '-b', 'gadget-branch'])
  const gadget = join(root, 'openspec', 'changes', 'gadget')
  mkdirSync(gadget, { recursive: true })
  writeFileSync(join(gadget, '.openspec.yaml'), 'schema: spec-driven\n')
  writeFileSync(join(gadget, 'proposal.md'), '# Gadget\n')
  writeFileSync(join(root, 'gadget.txt'), 'gadget\n')
  git(root, ['add', 'openspec/changes/gadget', 'gadget.txt'])
  git(root, ['commit', '-qm', 'gadget change'])
  const head = git(root, ['rev-parse', 'HEAD'])
  git(root, ['push', '-q', 'origin', 'HEAD:refs/pull/13/head'])
  git(root, ['checkout', '-q', 'main'])
  const watch = JSON.parse(readFileSync(join(resolvePaths(root).cache, 'state.json'), 'utf8'))
  watch.prs['13'] = {
    number: 13,
    head,
    base: git(root, ['merge-base', 'origin/main', head]),
    baseTip: git(root, ['rev-parse', 'origin/main']),
    change: 'gadget',
    worktree: join(resolvePaths(root).worktrees, 'pr-13'),
    round: 1,
    status: 'commented',
    error: null,
    commentId: 'https://example.test/comment/2',
    updatedAt: new Date().toISOString(),
  }
  saveState(root, watch)
  const prs = {
    12: JSON.parse(prJson(head)),
    13: JSON.parse(prJson(head, 'main', {
      number: 13,
      files: [{ path: 'openspec/changes/gadget/proposal.md' }, { path: 'gadget.txt' }],
      comments: [{ author: { login: LOGIN }, body: `## Apply review\n\n**Review result:** passed\n\n<!-- pr-review: pr=13 head=${head} round=1 format=2 -->` }],
    })),
  }
  const labels = { 12: [], 13: [{ name: LANDING_LABEL }] }
  const gh = (args) => {
    if (args[0] === 'api') return LOGIN
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify(prs[Number(args[2])])
    if (args[0] === 'pr' && args[1] === 'list') {
      return JSON.stringify(Object.keys(prs).map((key) => ({ number: Number(key), labels: labels[key] })))
    }
    throw new Error(`unexpected gh ${args.join(' ')}`)
  }
  saveLandings(root, { schemaVersion: 1, lands: { 12: { number: 12, phase: REVIEW_FAILED_PHASE, error: 'reviewer gone', merged: false, mergedHead: null } } })
  assert.throws(() => prepareLanding({ root, number: 13, apply: true, gh }), /PR #12 is already landing in phase review-failed/)
  const listed = listLandingCandidates({ root, gh })
  assert.equal(listed.candidates.length, 0)
  assert.match(listed.refused.find((item) => item.number === 13).reason, /PR #12 is already landing in phase review-failed/)

  abandonLanding({ root, number: 12, apply: true })
  const prepared = prepareLanding({ root, number: 13, apply: true, gh })
  assert.equal(prepared.phase, 'prepared')
  assert.equal(prepared.change, 'gadget')
  assert.equal(loadLandings(root).lands['13'].phase, 'prepared')
})

test('candidates refuses every landing phase documented as stopped', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({
    pr: JSON.parse(prJson(head)),
    list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }],
  })
  const doc = readFileSync(new URL('../docs/pr-review.md', import.meta.url), 'utf8')
  const sentence = doc.match(/Landing phases are ([^.]*)\./)
  assert.ok(sentence, 'docs/pr-review.md names the landing phases')
  const phases = [...sentence[1].matchAll(/`([a-z-]+)`/g)].map((match) => match[1])
  assert.ok(phases.length >= 11, `documented phases: ${phases.join(', ')}`)
  for (const phase of phases) {
    saveLandings(root, { schemaVersion: 1, lands: { 12: { number: 12, phase, error: 'recorded failure' } } })
    const result = listLandingCandidates({ root, gh: fake })
    assert.deepEqual(result.candidates, [], `${phase} must not be a candidate`)
    assert.equal(result.refused.length, 1, `${phase} must be refused once`)
    assert.equal(result.refused[0].number, 12)
    assert.match(result.refused[0].reason, new RegExp(`phase ${phase}|is ${phase}:`), `${phase} must be named`)
  }
  saveLandings(root, { schemaVersion: 1, lands: { 12: { number: 12, phase: 'mystery-phase', error: 'recorded failure' } } })
  const unknown = listLandingCandidates({ root, gh: fake })
  assert.deepEqual(unknown.candidates, [], 'an unknown phase must not be a candidate')
  assert.equal(unknown.refused.length, 1, 'an unknown phase must be refused once')
  assert.match(unknown.refused[0].reason, /mystery-phase/, 'an unknown phase must be named')
})

test('state --fail records review-failed, keeps the checkout and abandon clears it', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const worktree = join(resolvePaths(root).worktrees, 'pr-12-land')
  mkdirSync(worktree, { recursive: true })
  saveLandings(root, {
    schemaVersion: 1,
    lands: {
      12: {
        number: 12,
        phase: 'prepared',
        worktree,
        landingBranch: 'pr-land/12',
        error: null,
        merged: false,
        mergedHead: null,
      },
    },
  })
  const recorded = failLanding({ root, number: 12, error: 'reviewer unavailable', apply: true })
  assert.equal(recorded.phase, REVIEW_FAILED_PHASE)
  assert.equal(recorded.error, 'reviewer unavailable')
  const again = failLanding({ root, number: 12, error: 'still unavailable', apply: true })
  assert.equal(again.phase, REVIEW_FAILED_PHASE)
  assert.equal(again.error, 'still unavailable')
  assert.equal(loadLandings(root).lands['12'].worktree, worktree)
  assert.equal(existsSync(worktree), true)
  assert.deepEqual(abandonLanding({ root, number: 12, apply: true }), { abandoned: 12 })
  assert.equal(loadLandings(root).lands['12'], undefined)
  const readmitted = listLandingCandidates({
    root,
    gh: fakeGh({
      pr: JSON.parse(prJson(head)),
      list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }],
    }),
  })
  assert.equal(readmitted.candidates.length, 1)
  assert.equal(readmitted.candidates[0].number, 12)
})

test('state --fail refuses a landing past the final review', () => {
  const { root, remote } = makeRepo()
  addPullRequest(root, remote)
  saveLandings(root, { schemaVersion: 1, lands: { 12: { number: 12, phase: 'reviewed' } } })
  assert.throws(() => failLanding({ root, number: 12, error: 'x', apply: true }), /only a prepared landing/)
})



function cleanup(...directories) {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true })
}

test('a local landing lock refuses every contributor landing command', () => {
  const { root, remote } = makeRepo()
  try {
    const { head } = addPullRequest(root, remote)
    const fake = fakeGh({ pr: JSON.parse(prJson(head)), list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }] })
    acquireLock({ root, session: 'local-owner', token: 'local-token', pr: 99 })
    assert.throws(() => assertLandingLockFree(root), /landing lock belongs to another session/)
    assert.throws(
      () => planLanding({ root, number: 12, gh: fake }),
      /landing lock belongs to another session/,
    )
    assert.throws(
      () => planLanding({ root, number: 12, gh: fake, session: 'local-owner', token: 'wrong' }),
      /landing lock token does not match/,
    )
    saveLocalState(root, {
      schemaVersion: 1,
      prs: {
        99: {
          number: 99, change: 'widget', branch: 'local-branch', head: 'a'.repeat(40),
          tree: 'c'.repeat(40), record: 'apply-local', ownerSession: 'local-owner', phase: 'published',
        },
      },
    })
    assert.throws(
      () => planLanding({ root, number: 12, gh: fake, session: 'local-owner', token: 'local-token' }),
      /owns local PR #99/,
    )
    assert.throws(
      () => assertLandingLockFree(root, { session: 'local-owner', token: 'local-token' }),
      /owns local PR #99/,
    )
    assert.throws(() => prepareLanding({ root, number: 12, gh: fake, apply: true }), /landing lock belongs to another session/)
    assert.throws(() => syncLanding({ root, number: 12, gh: fake }), /landing lock belongs to another session/)
    for (const run of [
      () => reviewedLanding({ root, number: 12, apply: true }),
      () => mergeLanding({ root, number: 12, gh: fake, apply: true }),
      () => archiveLanding({ root, number: 12, apply: true }),
      () => pushLanding({ root, number: 12, apply: true }),
      () => finishLanding({ root, number: 12, apply: true }),
      () => abandonLanding({ root, number: 12, apply: true }),
    ]) {
      assert.throws(run, /landing lock belongs to another session/)
    }
    const blocked = listLandingCandidates({ root, gh: fake })
    assert.deepEqual(blocked.candidates, [])
    assert.match(blocked.blocked, /landing lock belongs to another session/)
    forceRelease({ root, reason: 'test' })
    assert.equal(planLanding({ root, number: 12, gh: fake }).change, 'widget')
  } finally {
    cleanup(root, remote)
  }
})

test('contributor landing excludes an owner-managed local pull request', () => {
  const { root, remote } = makeRepo()
  try {
    const { head } = addPullRequest(root, remote)
    saveLocalState(root, {
      schemaVersion: 1,
      prs: {
        12: {
          number: 12,
          change: 'widget',
          branch: 'openspec/apply/local-widget-12345678',
          head,
          tree: 'f'.repeat(40),
          record: 'local#widget',
          ownerSession: 'owner-1',
          phase: 'published',
        },
      },
    })
    const fake = fakeGh({ pr: JSON.parse(prJson(head)), list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }] })
    assert.throws(() => planLanding({ root, number: 12, gh: fake }), /owner-managed locally/)
    assert.throws(() => prepareLanding({ root, number: 12, gh: fake, apply: true }), /owner-managed locally/)
    assert.throws(() => syncLanding({ root, number: 12, gh: fake }), /owner-managed locally/)
    const result = listLandingCandidates({ root, gh: fake })
    assert.deepEqual(result.candidates, [])
    assert.match(result.refused[0].reason, /owner-managed locally/)
    assert.doesNotThrow(() => assertNotLocal(root, 13))
  } finally {
    cleanup(root, remote)
  }
})

test('a corrupt local owner state refuses contributor landing', () => {
  const { root, remote } = makeRepo()
  try {
    const { head } = addPullRequest(root, remote)
    const file = join(resolvePaths(root).cache, 'local-prs.json')
    writeFileSync(file, '{not json')
    const fake = fakeGh({ pr: JSON.parse(prJson(head)), list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }] })
    assert.throws(() => planLanding({ root, number: 12, gh: fake }), /corrupt/)
    const result = listLandingCandidates({ root, gh: fake })
    assert.deepEqual(result.candidates, [])
    assert.match(result.refused[0].reason, /corrupt/)
  } finally {
    cleanup(root, remote)
  }
})

test('a new landing is refused while local main leads origin/main', () => {
  const { root, remote } = makeRepo()
  try {
    const { head } = addPullRequest(root, remote)
    writeFileSync(join(root, 'local-only.txt'), 'local\n')
    git(root, ['add', 'local-only.txt'])
    git(root, ['commit', '-qm', 'local main leads'])
    const fake = fakeGh({ pr: JSON.parse(prJson(head)), list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }] })
    assert.throws(() => planLanding({ root, number: 12, gh: fake }), /local main leads origin\/main.*push-landed.*--offline/)
    assert.throws(() => prepareLanding({ root, number: 12, gh: fake, apply: true }), /push-landed/)
    assert.throws(() => syncLanding({ root, number: 12, gh: fake }), /push-landed/)
    const blocked = listLandingCandidates({ root, gh: fake })
    assert.deepEqual(blocked.candidates, [])
    assert.match(blocked.blocked, /local main leads origin\/main/)
    git(root, ['push', '-q', 'origin', 'main'])
    assert.throws(() => planLanding({ root, number: 12, gh: fake }), /behind origin\/main; run sync 12/)
  } finally {
    cleanup(root, remote)
  }
})


test('a contributor landing may hold the landing lock for its own run', () => {
  const { root, remote } = makeRepo()
  try {
    const { head } = addPullRequest(root, remote)
    const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
    acquireLock({ root, session: 'watch-1', token: 'watch-token', pr: 12 })
    const prepared = prepareLanding({ root, number: 12, gh: fake, apply: true, session: 'watch-1' })
    assert.equal(prepared.phase, 'prepared')
    const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
    reviewRecord(root, tree)
    reviewedLanding({ root, number: 12, apply: true, session: 'watch-1' })
    const onMerge = () => {
      git(root, ['push', '-q', 'origin', `${prepared.landingHead}:refs/heads/main`])
    }
    mergeLanding({ root, number: 12, apply: true, session: 'watch-1', gh: fakeGh({ pr: JSON.parse(prJson(head)), onMerge }) })
    renameSync(join(root, 'openspec/changes/widget'), join(root, 'openspec/changes/archive/2026-01-01-widget'))
    archiveLanding({ root, number: 12, apply: true, session: 'watch-1' })
    git(root, ['push', '-q', 'origin', 'main'])
    pushLanding({ root, number: 12, apply: true, session: 'watch-1' })
    const manifest = finishLanding({ root, number: 12, apply: true, session: 'watch-1' })
    assert.equal(manifest.change, 'widget')
    assert.equal(loadLandings(root).lands['12'], undefined)
    assert.equal(existsSync(join(resolvePaths(root).landingLock)), false)
  } finally {
    cleanup(root, remote)
  }
})

test('a ready contributor landing merges, archives, pushes and finishes in one run', () => {
  const { root, remote } = makeRepo()
  try {
    const { head } = addPullRequest(root, remote)
    const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
    const prepared = prepareLanding({ root, number: 12, apply: true, gh: fake })
    const tree = git(prepared.worktree, ['rev-parse', 'HEAD^{tree}'])
    reviewRecord(root, tree)
    reviewedLanding({ root, number: 12, apply: true })
    const onMerge = () => {
      git(root, ['push', '-q', 'origin', `${prepared.landingHead}:refs/heads/main`])
    }
    const merged = mergeLanding({ root, number: 12, apply: true, gh: fakeGh({ pr: JSON.parse(prJson(head)), onMerge }) })
    assert.equal(merged.phase, 'archive-pending')
    renameSync(join(root, 'openspec/changes/widget'), join(root, 'openspec/changes/archive/2026-01-01-widget'))
    const archived = archiveLanding({ root, number: 12, apply: true })
    assert.equal(archived.phase, 'archived')
    git(root, ['push', '-q', 'origin', 'main'])
    const pushed = pushLanding({ root, number: 12, apply: true })
    assert.equal(pushed.phase, 'pushed')
    const manifest = finishLanding({ root, number: 12, apply: true })
    assert.equal(manifest.change, 'widget')
    assert.equal(loadLandings(root).lands['12'], undefined)
    assert.equal(existsSync(prepared.worktree), false)
    assert.equal(loadState(root).prs['12'], undefined)
  } finally {
    cleanup(root, remote)
  }
})

function addBatchPullRequest(root, remote, number) {
  const branch = `pr-branch-${number}`
  const file = `feature-${number}.txt`
  git(root, ['checkout', '-q', '-b', branch])
  writeFileSync(join(root, file), `feature ${number}\n`)
  git(root, ['add', file])
  git(root, ['commit', '-qm', `pr ${number} change`])
  const head = git(root, ['rev-parse', 'HEAD'])
  git(root, ['push', '-q', 'origin', `HEAD:refs/pull/${number}/head`])
  git(root, ['checkout', '-q', 'main'])
  return head
}

function batchRows(entries) {
  return entries.map(({ number, head, crossRepository = false, mergeStateStatus = 'BEHIND' }) => ({
    number,
    headRefOid: head,
    baseRefName: 'main',
    isDraft: false,
    isCrossRepository: crossRepository,
    labels: [{ name: LANDING_LABEL }],
    mergeStateStatus,
    files: [{ path: 'openspec/changes/widget/proposal.md' }],
  }))
}

function batchGh(rows, { failNumbers = [], newHead = 'e'.repeat(40), stuckHeads = false, viewHead } = {}) {
  const calls = []
  const updated = new Set()
  const runner = (args) => {
    calls.push(args)
    if (args[0] === 'pr' && args[1] === 'list') {
      const limit = Number(args[args.indexOf('--limit') + 1])
      return JSON.stringify(rows.slice(0, limit))
    }
    if (args[0] === 'api' && args[1] === 'user') return LOGIN
    if (args[0] === 'api' && args[1] === '--method') {
      const match = /pulls\/(\d+)\/update-branch/.exec(String(args[3]))
      const number = Number(match[1])
      if (failNumbers.includes(number)) throw new Error(`update rejected for ${number}`)
      updated.add(number)
      return '{}'
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      const number = Number(args[2])
      const row = rows.find((entry) => Number(entry.number) === number)
      const head = viewHead === undefined ? row.headRefOid : viewHead
      if (args.includes('headRefOid')) {
        return JSON.stringify({ headRefOid: stuckHeads ? head : (updated.has(number) ? newHead : head) })
      }
      return JSON.stringify({
        number,
        state: 'OPEN',
        isDraft: false,
        headRefOid: head,
        baseRefOid: 'b'.repeat(40),
        baseRefName: 'main',
        statusCheckRollup: [{ conclusion: 'SUCCESS' }],
        files: [{ path: 'openspec/changes/widget/proposal.md' }],
        labels: row.labels,
        isCrossRepository: row.isCrossRepository === true,
        mergeable: 'MERGEABLE',
        mergeStateStatus: row.mergeStateStatus,
      })
    }
    throw new Error(`unexpected gh ${args.join(' ')}`)
  }
  runner.calls = calls
  return runner
}

test('sync-batch updates every eligible branch and records the new heads', () => {
  const { root, remote } = makeRepo()
  const heads = {
    12: addBatchPullRequest(root, remote, 12),
    13: addBatchPullRequest(root, remote, 13),
    14: addBatchPullRequest(root, remote, 14),
  }
  advanceMain(root)
  const rows = batchRows([
    { number: 12, head: heads[12] },
    { number: 13, head: heads[13] },
    { number: 14, head: heads[14] },
  ])
  const newHead = 'e'.repeat(40)
  const gh = batchGh(rows, { newHead })
  const dry = syncBatch({ root, gh })
  assert.equal(dry.locked, false)
  assert.equal(dry.changed, false)
  assert.deepEqual(dry.results.map((entry) => entry.status), ['planned', 'planned', 'planned'])
  assert.equal(dry.results[0].previousHead, heads[12])
  assert.equal(dry.results[0].newHead, null)
  assert.equal(existsSync(join(resolvePaths(root).cache, 'landings.json')), false)
  const applied = syncBatch({ root, gh, apply: true, pollAttempts: 1, pollIntervalMs: 0 })
  assert.equal(applied.changed, true)
  assert.equal(applied.updated, 3)
  assert.deepEqual(applied.results.map((entry) => entry.number), [12, 13, 14])
  assert.equal(applied.results[0].previousHead, heads[12])
  assert.equal(applied.results[0].newHead, newHead)
  const landings = loadLandings(root)
  assert.equal(landings.lands['12'], undefined)
  assert.deepEqual(Object.keys(landings.syncs).sort(), ['12', '13', '14'])
  assert.equal(gh.calls.some((args) => args[0] === 'pr' && args[1] === 'comment'), false)
  assert.equal(gh.calls.some((args) => args[0] === 'label'), false)
  assert.equal(gh.calls.some((args) => args.includes('--force') || args.includes('--admin')), false)
})

test('sync-batch reports a refused update, a fork and a conflict and continues', () => {
  const { root, remote } = makeRepo()
  const heads = {
    12: addBatchPullRequest(root, remote, 12),
    13: addBatchPullRequest(root, remote, 13),
    14: addBatchPullRequest(root, remote, 14),
    15: addBatchPullRequest(root, remote, 15),
  }
  advanceMain(root)
  const rows = batchRows([
    { number: 12, head: heads[12] },
    { number: 13, head: heads[13] },
    { number: 14, head: heads[14], crossRepository: true },
    { number: 16, head: '9'.repeat(40), mergeStateStatus: 'DIRTY' },
    { number: 15, head: heads[15] },
  ])
  const gh = batchGh(rows, { failNumbers: [13], newHead: 'f'.repeat(40) })
  const result = syncBatch({ root, gh, apply: true, pollAttempts: 1, pollIntervalMs: 0 })
  assert.equal(result.updated, 2)
  assert.deepEqual(
    result.results.map((entry) => `${entry.number}:${entry.status}`),
    ['12:synced', '13:refused', '14:refused', '16:refused', '15:synced'],
  )
  assert.match(result.results[1].reason, /update rejected for 13/)
  assert.match(result.results[2].reason, /cross-repository/)
  assert.match(result.results[3].reason, /merge state is DIRTY/)
  assert.equal(result.results[1].previousHead, heads[13])
  assert.equal(loadLandings(root).lands['12'], undefined)
  assert.deepEqual(Object.keys(loadLandings(root).syncs).sort(), ['12', '15'])
})

test('sync-batch refuses a landing lock even for the same session', () => {
  const { root, remote } = makeRepo()
  const heads = { 12: addBatchPullRequest(root, remote, 12) }
  advanceMain(root)
  const rows = batchRows([{ number: 12, head: heads[12] }])
  const gh = batchGh(rows)
  acquireLock({ root, session: 'local-owner', token: 'local-token', pr: 99 })
  const result = syncBatch({ root, gh, apply: true, session: 'local-owner', token: 'local-token' })
  assert.equal(result.locked, true)
  assert.equal(result.apply, true)
  assert.deepEqual(result.results, [])
  assert.equal(existsSync(join(resolvePaths(root).cache, 'landings.json')), false)
})

test('sync-batch applies at most the configured number of updates', () => {
  const { root, remote } = makeRepo()
  const heads = {
    12: addBatchPullRequest(root, remote, 12),
    13: addBatchPullRequest(root, remote, 13),
  }
  advanceMain(root)
  const rows = batchRows([
    { number: 12, head: heads[12] },
    { number: 13, head: heads[13] },
  ])
  const gh = batchGh(rows, { newHead: 'd'.repeat(40) })
  const result = syncBatch({ root, gh, apply: true, limit: 1, pollAttempts: 1, pollIntervalMs: 0 })
  assert.equal(result.updated, 1)
  assert.equal(result.changed, true)
  assert.deepEqual(result.results.map((entry) => entry.number), [12])
  assert.deepEqual(Object.keys(loadLandings(root).syncs), ['12'])
})

test('sync-batch argument parsing rejects a number and command options', () => {
  const options = parseArgs(['sync-batch', '--apply'])
  assert.equal(options.command, 'sync-batch')
  assert.equal(options.apply, true)
  assert.throws(() => parseArgs(['sync-batch', '12']), /no positional/)
  assert.throws(() => parseArgs(['sync-batch', '--commit', 'abc']), /no --commit/)
  assert.equal(parseArgs(['sync-batch']).apply, false)
})

test('candidates finds a labeled entry behind a long unlabeled prefix', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const rows = []
  for (let number = 1; number <= 999; number += 1) rows.push({ number, labels: [] })
  rows.push({ number: 12, labels: [{ name: LANDING_LABEL }] })
  const limits = []
  const fake = (args) => {
    if (args[0] === 'pr' && args[1] === 'list') {
      assert.equal(args[args.indexOf('--label') + 1], LANDING_LABEL)
      const limit = Number(args[args.indexOf('--limit') + 1])
      limits.push(limit)
      const labeled = rows.filter((row) => row.labels.some((label) => label.name === LANDING_LABEL))
      return JSON.stringify(labeled.slice(0, limit))
    }
    if (args[0] === 'pr' && args[1] === 'view') return prJson(head)
    if (args[0] === 'api') return LOGIN
    throw new Error(`unexpected gh ${args.join(' ')}`)
  }
  const result = listLandingCandidates({ root, gh: fake })
  assert.deepEqual(result.candidates.map((candidate) => candidate.number), [12])
  assert.deepEqual(limits, [PR_LIST_LIMIT])
})

test('sync-batch reports an empty and an all-refused batch without stopping', () => {
  const { root, remote } = makeRepo()
  const empty = syncBatch({ root, gh: batchGh([]) })
  assert.equal(empty.changed, false)
  assert.deepEqual(empty.results, [])
  const head = addBatchPullRequest(root, remote, 12)
  advanceMain(root)
  const refused = syncBatch({
    root,
    gh: batchGh(batchRows([{ number: 12, head }]), { failNumbers: [12] }),
    apply: true,
    pollAttempts: 1,
    pollIntervalMs: 0,
  })
  assert.equal(refused.changed, false)
  assert.equal(refused.updated, 0)
  assert.deepEqual(refused.results.map((entry) => entry.status), ['refused'])
})

test('sync-batch applies the default 20-update limit and reports the remainder', () => {
  const { root, remote } = makeRepo()
  const entries = []
  for (let number = 100; number < 121; number += 1) {
    entries.push({ number, head: addBatchPullRequest(root, remote, number) })
  }
  advanceMain(root)
  const rows = batchRows(entries)
  const gh = batchGh(rows, { newHead: 'c'.repeat(40) })
  const result = syncBatch({ root, gh, apply: true, pollAttempts: 1, pollIntervalMs: 0 })
  assert.equal(result.updated, 20)
  assert.equal(result.eligible, 21)
  assert.equal(result.remaining, 1)
  assert.equal(result.results.length, 20)
  assert.equal(Object.keys(loadLandings(root).syncs).length, 20)
})

test('sync-batch reports a head that never changes and continues', () => {
  const { root, remote } = makeRepo()
  const heads = {
    12: addBatchPullRequest(root, remote, 12),
    13: addBatchPullRequest(root, remote, 13),
  }
  advanceMain(root)
  const rows = batchRows([
    { number: 12, head: heads[12] },
    { number: 13, head: heads[13] },
  ])
  const result = syncBatch({
    root,
    gh: batchGh(rows, { stuckHeads: true }),
    apply: true,
    pollAttempts: 1,
    pollIntervalMs: 0,
  })
  assert.equal(result.updated, 0)
  assert.equal(result.changed, false)
  assert.deepEqual(result.results.map((entry) => entry.status), ['refused', 'refused'])
  assert.match(result.results[0].reason, /did not change within 1 polls/)
  assert.equal(result.results[0].previousHead, heads[12])
})

test('sync-batch skips an up-to-date branch and reports the previous head', () => {
  const { root, remote } = makeRepo()
  advanceMain(root)
  const head = addBatchPullRequest(root, remote, 12)
  const rows = batchRows([{ number: 12, head }])
  const result = syncBatch({
    root,
    gh: batchGh(rows),
    apply: true,
    pollAttempts: 1,
    pollIntervalMs: 0,
  })
  assert.equal(result.changed, false)
  assert.deepEqual(result.results.map((entry) => `${entry.number}:${entry.status}`), ['12:skipped'])
  assert.match(result.results[0].reason, /already contains origin\/main/)
  assert.equal(result.results[0].previousHead, head)
})

test('sync-batch reports the head it synced when the head moved after the list', () => {
  const { root, remote } = makeRepo()
  const head = addBatchPullRequest(root, remote, 12)
  advanceMain(root)
  const listHead = 'a'.repeat(40)
  const rows = batchRows([{ number: 12, head: listHead }])
  const gh = batchGh(rows, { viewHead: head, newHead: 'b'.repeat(40) })
  const dry = syncBatch({ root, gh })
  assert.equal(dry.results[0].previousHead, head)
  const applied = syncBatch({ root, gh, apply: true, pollAttempts: 1, pollIntervalMs: 0 })
  assert.equal(applied.results[0].previousHead, head)
  assert.equal(applied.results[0].newHead, 'b'.repeat(40))
})

test('sync-batch counts only planned syncs against the dry-run limit', () => {
  const { root, remote } = makeRepo()
  const head = addBatchPullRequest(root, remote, 21)
  advanceMain(root)
  const rows = []
  for (let number = 1; number <= 20; number += 1) {
    rows.push(batchRows([{ number, head: 'a'.repeat(40), crossRepository: true }])[0])
  }
  rows.push(batchRows([{ number: 21, head }])[0])
  const result = syncBatch({ root, gh: batchGh(rows) })
  assert.equal(result.results.length, 21)
  assert.equal(result.results.at(-1).status, 'planned')
  assert.equal(result.results.at(-1).number, 21)
  assert.equal(result.remaining, 0)
})

test('sync-batch reads the open list without change paths and inspects each labeled row', () => {
  const { root, remote } = makeRepo()
  try {
    const head = addBatchPullRequest(root, remote, 12)
    advanceMain(root)
    const gh = batchGh(batchRows([{ number: 12, head }]))
    const result = syncBatch({ root, gh, apply: true, pollAttempts: 1, pollIntervalMs: 0 })
    const list = gh.calls.find((args) => args[0] === 'pr' && args[1] === 'list')
    const fields = list[list.indexOf('--json') + 1]
    assert.equal(fields.split(',').includes('files'), false)
    assert.equal(fields.split(',').includes('mergeStateStatus'), false)
    assert.equal(fields.split(',').includes('labels'), true)
    assert.deepEqual(
      gh.calls.find((args) => args[0] === 'pr' && args[1] === 'view' && args.includes('files')),
      ['pr', 'view', '12', '--json', 'files'],
    )
    assert.equal(result.changed, true)
    assert.equal(result.eligible, 1)
  } finally {
    cleanup(root, remote)
  }
})

test('sync-batch leaves out a row that changes two active changes', () => {
  const { root, remote } = makeRepo()
  try {
    const heads = {
      12: addBatchPullRequest(root, remote, 12),
      13: addBatchPullRequest(root, remote, 13),
    }
    advanceMain(root)
    const base = batchGh(batchRows([
      { number: 12, head: heads[12] },
      { number: 13, head: heads[13] },
    ]))
    const gh = (args) => {
      if (args[0] === 'pr' && args[1] === 'view' && args[2] === '13' && args.includes('files') && !args.includes('headRefOid')) {
        return JSON.stringify({ files: [{ path: 'openspec/changes/widget/proposal.md' }, { path: 'openspec/changes/other/proposal.md' }] })
      }
      return base(args)
    }
    const result = syncBatch({ root, gh, apply: true, pollAttempts: 1, pollIntervalMs: 0 })
    assert.equal(result.eligible, 1)
    assert.deepEqual(result.results.map((entry) => `${entry.number}:${entry.status}`), ['12:synced'])
    assert.equal(base.calls.some((args) => args[0] === 'api' && args[1] === '--method' && String(args[3]).includes('13')), false)
  } finally {
    cleanup(root, remote)
  }
})

test('sync-batch does not retry the open list itself', () => {
  const { root, remote } = makeRepo()
  try {
    const head = addBatchPullRequest(root, remote, 12)
    advanceMain(root)
    const base = batchGh(batchRows([{ number: 12, head }]))
    let lists = 0
    const gh = (args) => {
      if (args[0] === 'pr' && args[1] === 'list') {
        lists += 1
        throw new Error('gh pr list failed: HTTP 504: 504 Gateway Timeout (https://api.github.com/graphql)')
      }
      return base(args)
    }
    const result = syncBatch({ root, gh, apply: true, pollAttempts: 1, pollIntervalMs: 0 })
    assert.equal(lists, 1)
    assert.equal(result.unavailable, true)
    assert.equal(result.changed, false)
  } finally {
    cleanup(root, remote)
  }
})

test('sync-batch reports an inspection refusal without counting it in the remainder', () => {
  const { root, remote } = makeRepo()
  try {
    const heads = {
      12: addBatchPullRequest(root, remote, 12),
      13: addBatchPullRequest(root, remote, 13),
      14: addBatchPullRequest(root, remote, 14),
    }
    advanceMain(root)
    const base = batchGh(batchRows([
      { number: 12, head: heads[12] },
      { number: 13, head: heads[13] },
      { number: 14, head: heads[14] },
    ]))
    let views = 0
    const gh = (args) => {
      if (args[0] === 'pr' && args[1] === 'view' && args[2] === '12' && args.includes('files') && !args.includes('headRefOid')) {
        views += 1
        throw new Error('gh pr view 12 failed: HTTP 502: 502 Bad Gateway')
      }
      return base(args)
    }
    const result = syncBatch({ root, gh, apply: true, limit: 1, pollAttempts: 1, pollIntervalMs: 0 })
    assert.equal(views, 1)
    assert.equal(result.eligible, 2)
    assert.equal(result.updated, 1)
    assert.equal(result.remaining, 1)
    assert.deepEqual(result.results.map((entry) => `${entry.number}:${entry.status}`), ['12:refused', '13:synced'])
    assert.match(result.results[0].reason, /the changed paths of PR #12 could not be read: .*HTTP 502/)
  } finally {
    cleanup(root, remote)
  }
})

test('sync-batch does not retry the update-branch request', () => {
  const { root, remote } = makeRepo()
  try {
    const head = addBatchPullRequest(root, remote, 12)
    advanceMain(root)
    const base = batchGh(batchRows([{ number: 12, head }]))
    let updates = 0
    const gh = (args) => {
      if (args[0] === 'api' && args[1] === '--method') {
        updates += 1
        throw new Error('update-branch rejected: HTTP 502: 502 Bad Gateway')
      }
      return base(args)
    }
    const result = syncBatch({ root, gh, apply: true, pollAttempts: 1, pollIntervalMs: 0 })
    assert.equal(updates, 1)
    assert.equal(result.changed, false)
    assert.deepEqual(result.results.map((entry) => `${entry.number}:${entry.status}`), ['12:refused'])
    assert.match(result.results[0].reason, /update-branch failed for PR #12/)
  } finally {
    cleanup(root, remote)
  }
})

test('sync-batch reports an unavailable open list without writing state', () => {
  const { root, remote } = makeRepo()
  try {
    let lists = 0
    const gh = (args) => {
      assert.equal(args[0], 'pr')
      assert.equal(args[1], 'list')
      lists += 1
      throw new Error('gh pr list failed: HTTP 504: 504 Gateway Timeout')
    }
    const result = syncBatch({ root, gh, apply: true, pollAttempts: 1, pollIntervalMs: 0 })
    assert.equal(lists, 1)
    assert.equal(result.unavailable, true)
    assert.equal(result.apply, true)
    assert.equal(result.locked, false)
    assert.equal(result.changed, false)
    assert.deepEqual(result.results, [])
    assert.equal(existsSync(join(resolvePaths(root).cache, 'landings.json')), false)
  } finally {
    cleanup(root, remote)
  }
})

test('sync-batch leaves the retry policy to one layer', () => {
  const { root, remote } = makeRepo()
  try {
    const spawns = []
    const spawn = (command, args) => {
      spawns.push(args.join(' '))
      return { status: 1, signal: null, stdout: '', stderr: 'HTTP 504: 504 Gateway Timeout' }
    }
    const config = {
      timeoutMs: 20_000,
      attempts: 3,
      backoffMs: [0, 0],
      pollTimeoutMs: 5_000,
      probeTimeoutMs: 5_000,
      fetchTimeoutMs: 30_000,
    }
    const gh = (args, cwd) => ghRead(args, { cwd, spawn, config, sleep: () => {} })
    const result = syncBatch({ root, gh, apply: true, pollAttempts: 1, pollIntervalMs: 0 })
    assert.equal(result.unavailable, true)
    assert.equal(spawns.length, 3)
  } finally {
    cleanup(root, remote)
  }
})

test('the sync-batch command exits successfully when the open list is unavailable', () => {
  const { root, remote } = makeRepo()
  const bin = tempDir('dsh-fake-gh-')
  try {
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho "HTTP 504: 504 Gateway Timeout (https://api.github.com/graphql)" >&2\nexit 1\n', { mode: 0o755 })
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../scripts/pr-review-land.mjs', import.meta.url)), 'sync-batch', '--apply'],
      { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
    )
    assert.equal(result.status, 0, result.stderr)
    const parsed = JSON.parse(result.stdout)
    assert.equal(parsed.unavailable, true)
    assert.equal(parsed.apply, true)
    assert.equal(parsed.changed, false)
  } finally {
    cleanup(root, remote, bin)
  }
})

test('landing tolerates another change planning directory through prepare and merge', () => {
  const { root } = landingToArchivePending({ draft: true })
  assert.equal(loadLandings(root).lands['12'].phase, 'archive-pending')
  assert.equal(existsSync(join(root, 'openspec', 'changes', 'other', 'proposal.md')), true)
})

test('landing refuses own dirt, outside dirt, a staged index and off-main', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  const fake = fakeGh({ pr: JSON.parse(prJson(head)) })
  writeFileSync(join(root, 'openspec', 'changes', 'widget', 'extra.md'), 'extra\n')
  assert.throws(() => planLanding({ root, number: 12, gh: fake }), /clean main worktree[\s\S]*extra\.md/)
  rmSync(join(root, 'openspec', 'changes', 'widget', 'extra.md'))
  writeFileSync(join(root, 'notes.txt'), 'notes\n')
  assert.throws(() => planLanding({ root, number: 12, gh: fake }), /clean main worktree[\s\S]*notes\.txt/)
  rmSync(join(root, 'notes.txt'))
  writeFileSync(join(root, 'staged.txt'), 'staged\n')
  git(root, ['add', 'staged.txt'])
  assert.throws(() => planLanding({ root, number: 12, gh: fake }), /empty index/)
  git(root, ['reset', '-q', 'staged.txt'])
  rmSync(join(root, 'staged.txt'))
  git(root, ['checkout', '-q', '-b', 'side'])
  assert.throws(
    () => planLanding({ root, number: 12, gh: () => { throw new Error('must not be called') } }),
    /must run from main/,
  )
})

test('merge refuses a staged index before gh and stays reviewed', () => {
  const { root, head } = landingToReviewed()
  writeFileSync(join(root, 'staged.txt'), 'staged\n')
  git(root, ['add', 'staged.txt'])
  let merged = 0
  assert.throws(() => mergeLanding({
    root,
    number: 12,
    apply: true,
    gh: fakeGh({ pr: JSON.parse(prJson(head)), onMerge: () => { merged += 1 } }),
  }), /empty index/)
  assert.equal(merged, 0)
  assert.equal(loadLandings(root).lands['12'].phase, 'reviewed')
})

test('candidates tolerates another change planning directory', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  writeParallelDraft(root)
  const result = listLandingCandidates({
    root,
    gh: fakeGh({
      pr: JSON.parse(prJson(head)),
      list: [{ number: 12, labels: [{ name: LANDING_LABEL }] }],
    }),
  })
  assert.equal(result.blocked, undefined)
  assert.equal(result.candidates.length, 1)
})

test('sync runs with a dirty main worktree and refuses off main', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  advanceMain(root)
  writeFileSync(join(root, 'README.md'), 'dirty main\n')
  writeFileSync(join(root, 'notes.txt'), 'notes\n')
  const newHead = 'e'.repeat(40)
  const result = syncLanding({
    root,
    number: 12,
    apply: true,
    gh: syncGh(JSON.parse(prJson(head)), { newHead }),
    pollAttempts: 2,
    pollIntervalMs: 0,
  })
  assert.equal(result.newHead, newHead)
  git(root, ['checkout', '-q', '-b', 'side'])
  assert.throws(() => syncLanding({ root, number: 12, gh: syncGh(JSON.parse(prJson(head))) }), /must run from main/)
})

test('sync-batch runs with a dirty main worktree', () => {
  const { root, remote } = makeRepo()
  const { head } = addPullRequest(root, remote)
  advanceMain(root)
  writeFileSync(join(root, 'README.md'), 'dirty main\n')
  writeFileSync(join(root, 'notes.txt'), 'notes\n')
  const newHead = 'f'.repeat(40)
  let updated = false
  const pr = JSON.parse(prJson(head))
  const gh = (args) => {
    if (args[0] === 'pr' && args[1] === 'list') {
      return JSON.stringify([{
        number: 12,
        headRefName: 'pr-branch',
        headRefOid: head,
        baseRefName: 'main',
        isDraft: false,
        isCrossRepository: false,
        labels: [{ name: LANDING_LABEL }],
      }])
    }
    if (args[0] === 'pr' && args[1] === 'view' && args.includes('files')) {
      return JSON.stringify({ files: [{ path: 'openspec/changes/widget/proposal.md' }] })
    }
    if (args[0] === 'api' && args[1] === 'user') return LOGIN
    if (args[0] === 'api') {
      updated = true
      return '{}'
    }
    if (args[0] === 'pr' && args[1] === 'view' && args[4] === 'headRefOid') {
      return JSON.stringify({ headRefOid: updated ? newHead : head })
    }
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify(pr)
    throw new Error(`unexpected gh ${args.join(' ')}`)
  }
  const result = syncBatch({ root, apply: true, gh, pollAttempts: 2, pollIntervalMs: 0, retryDelayMs: 0 })
  assert.equal(result.changed, true)
  assert.equal(result.updated, 1)
})

test('archive commits only its own outputs and leaves a parallel draft untracked', () => {
  const { root } = landingToArchivePending()
  writeParallelDraft(root)
  moveWidgetToArchive(root)
  const entry = archiveLanding({ root, number: 12, apply: true })
  assert.equal(entry.phase, 'archived')
  const head = git(root, ['rev-parse', 'HEAD'])
  assert.equal(entry.archiveCommit, head)
  assert.equal(git(root, ['show', '-s', '--format=%B', 'HEAD']), 'chore(openspec): archive widget')
  const paths = git(root, ['show', '--no-renames', '--name-only', '--format=', 'HEAD']).split('\n').filter((path) => path !== '')
  assert.ok(paths.some((path) => path.startsWith('openspec/changes/archive/2026-01-01-widget/')))
  assert.ok(paths.includes('openspec/changes/widget/proposal.md'))
  assert.equal(paths.some((path) => path.startsWith('openspec/changes/other/')), false)
  assert.equal(git(root, ['status', '--porcelain']), '?? openspec/changes/other/')
})

test('archive stages the named capability directories', () => {
  const { root } = landingToArchivePending({ changeSpec: true })
  moveWidgetToArchive(root)
  mkdirSync(join(root, 'openspec', 'specs', 'widget'), { recursive: true })
  writeFileSync(join(root, 'openspec', 'specs', 'widget', 'spec.md'), '# Merged widget spec\n')
  archiveLanding({ root, number: 12, apply: true })
  const paths = git(root, ['show', '--no-renames', '--name-only', '--format=', 'HEAD']).split('\n').filter((path) => path !== '')
  assert.ok(paths.includes('openspec/specs/widget/spec.md'))
  assert.ok(paths.some((path) => path.startsWith('openspec/changes/archive/2026-01-01-widget/specs/widget/')))
})

test('archive refuses a spec outside the named capabilities', () => {
  const { root } = landingToArchivePending()
  moveWidgetToArchive(root)
  mkdirSync(join(root, 'openspec', 'specs', 'other'), { recursive: true })
  writeFileSync(join(root, 'openspec', 'specs', 'other', 'spec.md'), '# Other\n')
  assert.throws(() => archiveLanding({ root, number: 12, apply: true }), /outside its outputs/)
  assert.equal(loadLandings(root).lands['12'].phase, 'archive-failed')
})

test('archive refuses a leftover under the source change directory', () => {
  const { root } = landingToArchivePending()
  moveWidgetToArchive(root)
  mkdirSync(join(root, 'openspec', 'changes', 'widget'), { recursive: true })
  writeFileSync(join(root, 'openspec', 'changes', 'widget', 'leftover.md'), 'leftover\n')
  assert.throws(() => archiveLanding({ root, number: 12, apply: true }), /outside its outputs/)
  assert.equal(loadLandings(root).lands['12'].phase, 'archive-failed')
})

test('archive refuses a staged set that is already committed', () => {
  const { root } = landingToArchivePending()
  moveWidgetToArchive(root)
  git(root, ['add', '-A'])
  git(root, ['commit', '-qm', 'chore(openspec): archive widget'])
  assert.throws(() => archiveLanding({ root, number: 12, apply: true }), /produced no staged changes/)
  assert.equal(loadLandings(root).lands['12'].phase, 'archive-failed')
})

test('archive --commit records a commit whose paths stay inside the archive scope', () => {
  const { root } = landingToArchivePending()
  moveWidgetToArchive(root)
  git(root, ['add', '-A'])
  git(root, ['commit', '-qm', 'chore(openspec): archive widget'])
  const head = git(root, ['rev-parse', 'HEAD'])
  const entry = archiveLanding({ root, number: 12, commit: head, apply: true })
  assert.equal(entry.phase, 'archived')
  assert.equal(entry.archiveCommit, head)
})

test('archive --commit refuses a commit that changes a path outside the scope', () => {
  const { root } = landingToArchivePending()
  moveWidgetToArchive(root)
  mkdirSync(join(root, 'openspec', 'changes', 'other'), { recursive: true })
  writeFileSync(join(root, 'openspec', 'changes', 'other', 'proposal.md'), '# Other\n')
  git(root, ['add', '-A'])
  git(root, ['commit', '-qm', 'chore(openspec): archive widget'])
  const head = git(root, ['rev-parse', 'HEAD'])
  assert.throws(
    () => archiveLanding({ root, number: 12, commit: head, apply: true }),
    /outside its scope/,
  )
  assert.equal(loadLandings(root).lands['12'].phase, 'archive-failed')
})

test('archive refuses a missing or ambiguous archived directory', () => {
  const first = landingToArchivePending()
  rmSync(join(first.root, 'openspec', 'changes', 'widget'), { recursive: true })
  git(first.root, ['rm', '-r', '--cached', '-q', '--', 'openspec/changes/widget'])
  assert.throws(() => archiveLanding({ root: first.root, number: 12, apply: true }), /has no archive directory/)
  const second = landingToArchivePending()
  moveWidgetToArchive(second.root)
  mkdirSync(join(second.root, 'openspec', 'changes', 'archive', '2026-01-02-widget'), { recursive: true })
  writeFileSync(join(second.root, 'openspec', 'changes', 'archive', '2026-01-02-widget', 'proposal.md'), '# Second\n')
  assert.throws(() => archiveLanding({ root: second.root, number: 12, apply: true }), /more than one archive directory/)
})

test('archive refuses an unsafe capability name and a staged index', () => {
  const first = landingToArchivePending()
  moveWidgetToArchive(first.root)
  mkdirSync(join(first.root, 'openspec', 'changes', 'archive', '2026-01-01-widget', 'specs', 'escape\\name'), { recursive: true })
  writeFileSync(
    join(first.root, 'openspec', 'changes', 'archive', '2026-01-01-widget', 'specs', 'escape\\name', 'spec.md'),
    '# Escape\n',
  )
  assert.throws(() => archiveLanding({ root: first.root, number: 12, apply: true }), /not a safe path segment/)
  const second = landingToArchivePending()
  moveWidgetToArchive(second.root)
  writeFileSync(join(second.root, 'staged.txt'), 'staged\n')
  git(second.root, ['add', 'staged.txt'])
  assert.throws(() => archiveLanding({ root: second.root, number: 12, apply: true }), /empty index/)
  assert.equal(loadLandings(second.root).lands['12'].phase, 'archive-failed')
})

test('the landing runner classifies writes and the head poll', () => {
  assert.equal(isGhWrite(['pr', 'merge', '12', '--rebase']), true)
  assert.equal(isGhWrite(['api', '--method', 'PUT', 'repos/{owner}/{repo}/pulls/12/update-branch']), true)
  assert.equal(isGhWrite(['api', 'user', '--jq', '.login']), false)
  assert.equal(isHeadPoll(['pr', 'view', '12', '--json', 'headRefOid']), true)
  assert.equal(isHeadPoll(['pr', 'view', '12', '--json', 'files']), false)
  assert.equal(isHeadPoll(['pr', 'list', '--state', 'open']), false)
})
