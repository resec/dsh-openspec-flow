import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  assertReviewIgnored,
  assertSafeSegment,
  ensureReviewIgnored,
  gitCommit,
  gitCommitPaths,
  gitMergeBase,
  gitTree,
  isFile,
  isGitRepository,
  readJson,
  readText,
  reviewDirectory,
  reviewKey,
  sha256,
  withReviewLock,
  withReviewLockAsync,
  writeJsonAtomic,
} from '../lib/review/store.js'
import { normalizeReviewDocument, reviewSection } from '../lib/review/config.js'
import { buildApplyBrief, buildDraftBrief, renderReportContract } from '../lib/review/brief.js'
import { diffArtifactFiles, draftObject } from '../lib/review/object.js'
import {
  applyVerificationsTo,
  assertReport,
  disposeFinding,
  recordFinding,
  summarizeFindings,
} from '../lib/review/report.js'
import { draftReadiness, reviewerWaiverCovers } from '../lib/review/readiness.js'
import {
  appendRevision,
  latestEntry,
  latestExtraRound,
  latestRound,
  nextRevisionNumber,
  nextRoundSeq,
  parseRoundToken,
  readReview,
  resolveRoundEntry,
  revisionDirName,
  roundEntries,
  roundRevisions,
} from '../lib/review/record.js'
import { archiveDraftAttempt } from '../lib/review/revision.js'
import { submitReport } from '../lib/review/submit.js'
import { anotherChangeInLocation } from '../lib/review/scope.js'
import { buildPolicy, draftEnabled, ensureApplyPolicy, ensurePolicy, needsPolicySupplement, policyApply, policyDraft, readPolicy, removePolicy, requireReviewConfig, supplementPolicy } from '../lib/review/policy.js'
import { pipelineOf, resolveEntry } from '../lib/review/entry.js'
import { relativeChangePath, storeSealSkipWarning } from '../lib/tools/review.js'
import { initFixtureRepo } from './git-fixture.mjs'

const CREATED = []

/** Build one parsed review document from section-shaped fixtures. */
function reviewConfigOf(reviews = {}) {
  const draft = reviews.draft ?? {}
  const apply = reviews.apply ?? {}
  return {
    profiles: {},
    reviews: { draft: 'd', apply: 'a' },
    draft: {
      object: 'directory',
      enabled: draft.enabled !== false,
      reviewers: draft.reviewers ?? 0,
      waitMinutes: draft.waitMinutes ?? 15,
      reviewerModel: draft.reviewerModel ?? { source: 'inherit' },
    },
    apply: {
      object: 'tree',
      enabled: apply.enabled !== false,
      reviewers: apply.reviewers ?? 0,
      waitMinutes: apply.waitMinutes ?? 15,
      reviewerModel: apply.reviewerModel ?? { source: 'inherit' },
    },
  }
}

/** Build one policy source fact set for tests. */
function sourceOf(path = 'openspec/reviews.json') {
  return { path, sha256: 'a'.repeat(64), profiles: { draft: 'd', apply: 'a' } }
}

function temp() {
  const root = mkdtempSync(join(tmpdir(), 'openspec-flow-review-unit-'))
  CREATED.push(root)
  return root
}

function changeFixture() {
  const root = temp()
  const changeRoot = join(root, 'openspec', 'changes', 'demo')
  mkdirSync(join(changeRoot, 'specs', 'theme'), { recursive: true })
  writeFileSync(join(changeRoot, 'proposal.md'), '# Proposal\n')
  writeFileSync(join(changeRoot, 'design.md'), '# Design\n')
  writeFileSync(join(changeRoot, 'tasks.md'), '- [ ] 1.1 Do it\n')
  writeFileSync(join(changeRoot, '.openspec.yaml'), 'schema: spec-driven\n')
  writeFileSync(join(changeRoot, 'specs', 'theme', 'spec.md'), '# Theme\n')
  return { root, changeRoot }
}

function finding(extra = {}) {
  return {
    id: 'R1-01',
    severity: 'major',
    axis: 'coherence',
    location: 'proposal.md',
    title: 'A title',
    problem: 'A problem',
    evidence: 'Some evidence',
    impact: 'Some impact',
    rule: 'A rule',
    failure: 'A failure',
    suggestion: 'A suggestion',
    status: 'open',
    firstRound: 1,
    ...extra,
  }
}

test.after(() => {
  for (const root of CREATED) rmSync(root, { recursive: true, force: true })
})

test('review keys and directories are safe and store-aware', () => {
  assert.equal(reviewKey(undefined, 'demo'), 'local#demo')
  assert.equal(reviewKey('store-a', 'demo'), 'store-a#demo')
  assert.equal(reviewDirectory('/p', '', 'demo'), '/p/openspec/.review/local#demo')
  assert.throws(() => reviewKey('', '../demo'), /path segment/)
  assert.throws(() => reviewKey('a/b', 'demo'), /path segment/)
})

test('a review key is unique per name', () => {
  assert.throws(() => reviewKey(undefined, 'a#b'), /must not contain '#'/)
  assert.throws(() => reviewKey('a#b', 'c'), /must not contain '#'/)
  assert.throws(() => reviewKey('a', 'b#c'), /must not contain '#'/)
  assert.throws(() => reviewKey(undefined, 'a\nb'), /control character/)
  assert.throws(() => reviewKey(undefined, 'a\u007fb'), /control character/)
  assert.throws(() => reviewKey(undefined, 'a\u0085b'), /control character/)
  assert.throws(() => reviewKey(undefined, 'a\u009fb'), /control character/)
  assert.equal(reviewKey('a-b', 'c'), 'a-b#c')
})

test('the review ignore entry is appended once', () => {
  const root = temp()
  mkdirSync(join(root, 'openspec'))
  writeFileSync(join(root, 'openspec', '.gitignore'), 'node_modules/\n')
  ensureReviewIgnored(root)
  ensureReviewIgnored(root)
  const text = readFileSync(join(root, 'openspec', '.gitignore'), 'utf8')
  assert.equal(text, 'node_modules/\n.review/\n')
  assert.doesNotThrow(() => assertReviewIgnored(root, join(root, 'openspec', '.review', 'x')))
})

test('the review ignore entry is not written when a repository rule already ignores it', () => {
  const root = temp()
  const run = (args) => {
    const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  initFixtureRepo(root)
  run(['config', 'user.email', 'test@example.com'])
  run(['config', 'user.name', 'Test'])
  writeFileSync(join(root, '.gitignore'), 'openspec/.review/\n')
  run(['add', '.gitignore'])
  run(['commit', '-m', 'ignore review'])
  ensureReviewIgnored(root, join(root, 'openspec', '.review', 'local#demo'))
  assert.equal(existsSync(join(root, 'openspec', '.gitignore')), false)
  assert.equal(run(['status', '--porcelain']), '')
  assert.doesNotThrow(() => assertReviewIgnored(root, join(root, 'openspec', '.review', 'local#demo')))
})

test('a failed ignore check keeps the write', () => {
  const root = temp()
  const run = (args) => {
    const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  initFixtureRepo(root)
  const outside = mkdtempSync(join(tmpdir(), 'openspec-flow-outside-'))
  try {
    ensureReviewIgnored(root, outside)
  } finally {
    rmSync(outside, { recursive: true, force: true })
  }
  assert.match(readFileSync(join(root, 'openspec', '.gitignore'), 'utf8'), /\.review\//)
})

test('the lock is exclusive and released', () => {
  const root = temp()
  const directory = join(root, 'review')
  let entered = false
  assert.throws(
    () => withReviewLock(directory, 'test', () => {
      entered = true
      withReviewLock(directory, 'nested', () => {})
    }),
    /another write holds/,
  )
  assert.equal(entered, true)
  assert.doesNotThrow(() => withReviewLock(directory, 'again', () => {}))
})

test('review config validates profiles and entries', () => {
  const good = normalizeReviewDocument({
    profiles: {
      d: {
        object: 'directory', enabled: true, reviewers: 0, waitMinutes: 15, reviewerModel: { source: 'inherit' },
      },
      a: {
        object: 'tree', enabled: true, reviewers: 1, waitMinutes: 20, reviewerModel: { source: 'inherit' },
      },
    },
    reviews: { draft: 'd', apply: 'a' },
  })
  assert.deepEqual(good.issues, [])
  assert.equal(good.value.draft.enabled, true)
  assert.equal(good.value.apply.reviewers, 1)
  const invalid = normalizeReviewDocument({
    profiles: { d: { object: 'directory', enabled: 'yes', reviewers: 2, waitMinutes: 121 } },
    reviews: { draft: 'd' },
  })
  assert.ok(invalid.issues.length >= 3)
  assert.deepEqual(reviewSection(reviewConfigOf({ draft: { enabled: false } }), 'draft'), {
    enabled: false,
    reviewers: 0,
    waitMinutes: 15,
    reviewerModel: { source: 'inherit' },
    passCriteria: 'major',
    allowDeferred: true,
    allowRejected: true,
  })
})

test('the draft object is stable and changes with an artifact', () => {
  const { changeRoot } = changeFixture()
  const first = draftObject(changeRoot, 'goal')
  const second = draftObject(changeRoot, 'goal')
  assert.deepEqual(first, second)
  writeFileSync(join(changeRoot, 'tasks.md'), '- [x] 1.1 Do it\n')
  const checkboxOnly = draftObject(changeRoot, 'goal')
  assert.equal(first.objectHash, checkboxOnly.objectHash)
  writeFileSync(join(changeRoot, 'tasks.md'), '- [ ] 1.2 Different task\n')
  const changed = draftObject(changeRoot, 'goal')
  assert.notEqual(first.objectHash, changed.objectHash)
})

test('the brief names the axes and the report contract', () => {
  const { root, changeRoot } = changeFixture()
  const object = draftObject(changeRoot, 'goal')
  const brief = buildDraftBrief({
    change: 'demo',
    objectHash: object.objectHash,
    intentHash: object.intentHash,
    files: object.files,
    projectRoot: root,
    round: 1,
  })
  assert.match(brief, /Draft review brief/)
  assert.match(brief, /"id": "R1-01"/)
  assert.match(brief, /"verifications": \[\]/)
  assert.match(brief, /`title`/)
  assert.match(brief, /review prompts, not report values/)
  assert.match(brief, /verified-fixed, verified-deferred, verified-rejected, still-open, regressed/)
  assert.match(brief, /required only for `critical` and `major`/)
  assert.match(brief, /pass criteria: every finding at or above `major`/)
  assert.match(brief, /below `major`, `deferred` is allowed and `rejected` is allowed/)
  assert.equal(brief.split('A finding carries').length - 1, 1)
  assert.equal(brief.split('After you submit').length - 1, 1)
  assert.equal(brief.split('A `pass` verdict requires').length - 1, 1)
  assert.match(brief, /Coherence/)
  assert.match(brief, /Intent fit/)
  assert.match(brief, /"verdict"/)
  assert.doesNotMatch(brief, /\bCLI\b/i)
  assert.match(brief, /Another change's directory under `openspec\/changes\/` is outside this review/)
  assert.match(brief, /Record such a concern in `outOfScope`/)
  assert.match(brief, /A finding that requires it to change is refused/)
})

test('the apply brief states the cross-change boundary', () => {
  const brief = buildApplyBrief({
    change: 'demo',
    round: 1,
    findings: [],
    commitSha: 'a'.repeat(40),
    treeSha: 'b'.repeat(40),
    baseCommit: 'd'.repeat(40),
    baseSource: 'seal',
    baseTreeSha: 'c'.repeat(40),
    diffPath: 'apply-round-1/diff.patch',
    changedPaths: [],
  })
  assert.match(brief, /Another change's directory under `openspec\/changes\/` is outside this review/)
  assert.match(brief, /Record such a concern in `outOfScope`/)
  assert.match(brief, /A finding that requires it to change is refused/)
  assert.match(brief, /whole committed tree \(the tree named in the brief\) is the review object/)
})

test('the report contract follows the round and the recorded findings', () => {
  const { root, changeRoot } = changeFixture()
  const object = draftObject(changeRoot, 'goal')
  const base = {
    change: 'demo',
    objectHash: object.objectHash,
    intentHash: object.intentHash,
    files: object.files,
    projectRoot: root,
  }
  const second = buildDraftBrief({ ...base, round: 2, findings: [] })
  assert.match(second, /"id": "R2-01"/)
  assert.doesNotMatch(second, /R1-01/)
  const withFixed = buildDraftBrief({ ...base, round: 2, findings: [{ id: 'R1-01', status: 'fixed' }] })
  assert.match(withFixed, /"verifications": \[\{ "id": "R1-01"/)
  const noEligible = buildDraftBrief({ ...base, round: 2, findings: [{ id: 'R1-01', status: 'verified' }] })
  assert.match(noEligible, /"verifications": \[\]/)
  assert.doesNotMatch(noEligible, /"verifications": \[\{/)
  assert.throws(() => buildDraftBrief(base), /positive integer round/)
  assert.throws(() => buildDraftBrief({ ...base, round: 0 }), /positive integer round/)
  assert.throws(
    () => renderReportContract({ round: 1, locationHint: ' ' }),
    /location hint/,
  )
  assert.throws(() => renderReportContract({ round: 1 }), /location hint/)
})

test('another change is detected in a finding location', () => {
  const own = 'demo'
  for (const location of [
    'proposal.md',
    'specs/theme/spec.md:12',
    'openspec/specs/change-review/spec.md:12',
    'lib/review/scope.js:1',
    '## Requirement: Scope',
    'openspec/changes/demo/proposal.md:12',
    'openspec/changes/Demo/proposal.md:12',
    'OPENSPEC/CHANGES/DEMO/specs/theme/spec.md:3',
    '../Demo/tasks.md:12',
    'apps/web/openspec/changes/demo/specs/theme/spec.md:3',
    'openspec/changes',
    'openspec/changes/',
    '../../outside.md',
  ]) {
    assert.equal(anotherChangeInLocation(location, own), undefined, location)
  }
  assert.equal(anotherChangeInLocation('openspec/changes/other/tasks.md:12', own), 'other')
  assert.equal(anotherChangeInLocation('openspec/changes/other', own), 'other')
  assert.equal(anotherChangeInLocation('openspec/changes/Other/tasks.md:12', own), 'Other')
  assert.equal(anotherChangeInLocation('OPENSPEC/CHANGES/other/x.md', own), 'other')
  assert.equal(anotherChangeInLocation('openspec/changes/archive/2026-01-01-other/tasks.md', own), 'archive/2026-01-01-other')
  assert.equal(anotherChangeInLocation('openspec/changes/Archive/2026-01-01-other/tasks.md', own), 'Archive/2026-01-01-other')
  assert.equal(anotherChangeInLocation('../other/tasks.md:12', own), 'other')
  assert.equal(anotherChangeInLocation('./../other/tasks.md', own), 'other')
  assert.equal(anotherChangeInLocation('specs/../../other/tasks.md', own), 'other')
  assert.equal(anotherChangeInLocation('openspec/changes/demo/../other/tasks.md', own), 'other')
  assert.equal(anotherChangeInLocation('apps/web/openspec/changes/other/tasks.md:12', own), 'other')
  assert.equal(anotherChangeInLocation('/repo/apps/web/openspec/changes/other/tasks.md:12', own), 'other')
  assert.equal(anotherChangeInLocation('test/fixtures/probe/openspec/changes/add-dark-mode/tasks.md:12', own), 'add-dark-mode')
  assert.equal(anotherChangeInLocation('openspec\\changes\\other\\tasks.md:12', own), 'other')
  assert.equal(anotherChangeInLocation('openspec/changes/other/tasks.md', ''), undefined)
  assert.equal(anotherChangeInLocation('', own), undefined)
})

test('report validation refuses a finding located in another change', () => {
  const scope = { change: 'demo' }
  const ownChange = finding({ location: 'openspec/changes/demo/proposal.md:12' })
  const ownChangeOtherCase = finding({ location: 'openspec/changes/Demo/proposal.md:12' })
  assert.doesNotThrow(() => assertReport(
    { verdict: 'changes-requested', summary: 'ok', findings: [ownChange] },
    { round: 1, findings: [], scope },
  ))
  assert.doesNotThrow(() => assertReport(
    { verdict: 'changes-requested', summary: 'ok', findings: [ownChangeOtherCase] },
    { round: 1, findings: [], scope },
  ))
  const other = finding({ location: 'openspec/changes/other/tasks.md:12' })
  const otherRootCase = finding({ location: 'OPENSPEC/CHANGES/other/x.md:12' })
  assert.throws(() => assertReport(
    { verdict: 'changes-requested', summary: 'ok', findings: [otherRootCase] },
    { round: 1, findings: [], scope },
  ), /another change.*outOfScope/)
  assert.throws(() => assertReport(
    { verdict: 'changes-requested', summary: 'ok', findings: [other] },
    { round: 1, findings: [], scope },
  ), /another change.*outOfScope/)
  assert.throws(() => assertReport(
    { verdict: 'changes-requested', summary: 'ok', findings: [other] },
    { round: 1, findings: [], kind: 'apply', scope },
  ), /another change.*outOfScope/)
  assert.doesNotThrow(() => assertReport(
    { verdict: 'pass', summary: 'ok', findings: [], outOfScope: ['openspec/changes/other/tasks.md:12'] },
    { round: 1, findings: [], scope },
  ))
  assert.doesNotThrow(() => assertReport(
    { verdict: 'changes-requested', summary: 'ok', findings: [other] },
    { round: 1, findings: [] },
  ))
})

test('submitReport refuses a cross-change finding before it stores a report', () => {
  const root = temp()
  const directory = join(root, 'review')
  mkdirSync(join(directory, 'round-1'), { recursive: true })
  const record = {
    change: 'demo',
    objectHash: 'hash',
    findings: [],
    rounds: [{ round: 1, objectHash: 'hash', startedAt: new Date().toISOString() }],
  }
  assert.throws(() => submitReport({
    directory,
    kind: 'draft',
    record,
    report: {
      verdict: 'changes-requested',
      summary: 'ok',
      findings: [finding({ location: 'openspec/changes/other/tasks.md:12' })],
    },
    currentHash: 'hash',
  }), /another change.*outOfScope/)
  assert.throws(() => submitReport({
    directory,
    kind: 'apply',
    record,
    report: {
      verdict: 'changes-requested',
      summary: 'ok',
      findings: [finding({ location: 'openspec/changes/other/tasks.md:12' })],
    },
    currentHash: 'hash',
  }), /another change.*outOfScope/)
  assert.equal(existsSync(join(directory, 'round-1', 'report.json')), false)
})

test('report validation rejects malformed findings and contradictory verdicts', () => {
  const valid = { verdict: 'pass', summary: 'ok', findings: [] }
  assert.doesNotThrow(() => assertReport(valid, { round: 1, findings: [] }))
  assert.throws(() => assertReport({ ...valid, verdict: 'unknown' }, { round: 1, findings: [] }), /verdict/)
  assert.throws(() => assertReport({ ...valid, findings: [finding({ impact: '' })] }, { round: 1, findings: [] }), /impact/)
  assert.throws(
    () => assertReport({ ...valid, verdict: 'pass', findings: [finding()] }, { round: 1, findings: [] }),
    /pass verdict/,
  )
  assert.throws(
    () => assertReport({ ...valid, verdict: 'changes-requested' }, { round: 1, findings: [] }),
    /changes-requested/,
  )
})

test('finding dispositions follow the lifecycle', () => {
  const blocker = finding()
  assert.throws(() => disposeFinding(blocker, { status: 'deferred', note: 'later' }), /cannot be deferred/)
  assert.throws(() => disposeFinding(blocker, { status: 'waived', approvedBy: 'user' }), /waiver text/)
  disposeFinding(blocker, { status: 'waived', approvedBy: 'user', waiver: 'accepted' })
  assert.equal(blocker.status, 'waived')

  const minor = finding({ id: 'R1-02', severity: 'minor' })
  assert.throws(() => disposeFinding(minor, { status: 'deferred', issue: '#12' }), /needs a note/)
  disposeFinding(minor, { status: 'deferred', note: 'later' })
  assert.equal(minor.status, 'deferred')

  const switched = finding({ id: 'R1-04', severity: 'minor' })
  assert.throws(
    () => disposeFinding(switched, { status: 'deferred', note: 'later', allowDeferred: false }),
    /deferred dispositions are disabled/,
  )
  assert.throws(
    () => disposeFinding(switched, { status: 'rejected', note: 'no', allowRejected: false }),
    /rejected dispositions are disabled/,
  )
  assert.throws(
    () => disposeFinding(switched, { status: 'deferred', note: 'later', passCriteria: 'nit' }),
    /at or above pass criteria nit/,
  )
  disposeFinding(switched, { status: 'deferred', note: 'later', passCriteria: 'critical' })
  assert.equal(switched.status, 'deferred')
  const fixed = finding({ id: 'R1-03', severity: 'minor' })
  assert.throws(() => disposeFinding(fixed, { status: 'fixed' }), /needs a note/)
  disposeFinding(fixed, { status: 'fixed', note: 'changed' })
  assert.equal(fixed.status, 'fixed')
})

test('a closed finding cannot be disposed again', () => {
  const waived = finding({ status: 'waived', approvedBy: 'user', waiver: 'accepted', waivedAt: '2026-11-24T00:00:00.000Z' })
  const beforeWaived = structuredClone(waived)
  assert.throws(() => disposeFinding(waived, { status: 'fixed', note: 'again' }), /^Error: finding R1-01 is already waived and closed, so it cannot be disposed again$/u)
  assert.deepEqual(waived, beforeWaived)

  const verified = finding({ status: 'verified', verifiedInRound: 2, verifiedAt: '2026-11-24T00:00:00.000Z' })
  const beforeVerified = structuredClone(verified)
  assert.throws(() => disposeFinding(verified, { status: 'waived', approvedBy: 'user', waiver: 'accepted' }), /^Error: finding R1-01 is already verified and closed, so it cannot be disposed again$/u)
  assert.deepEqual(verified, beforeVerified)

  // Readiness calls these two records unclosed, so the disposition path has to
  // stay open: refusing it would leave no tool that can repair the record.
  const unapproved = finding({ status: 'waived', waiver: 'accepted' })
  disposeFinding(unapproved, { status: 'waived', approvedBy: 'user', waiver: 'accepted' })
  assert.equal(unapproved.approvedBy, 'user')

  const unverified = finding({ status: 'verified', verifiedAt: '2026-11-24T00:00:00.000Z' })
  disposeFinding(unverified, { status: 'fixed', note: 'verified again' })
  assert.equal(unverified.status, 'fixed')
})

test('readiness accounts for verdict, blockers and stale hashes', () => {
  const base = {
    state: 'in-review',
    objectHash: 'hash',
    rounds: [{ round: 1, verdict: 'pass', report: { path: 'report.json' } }],
    findings: [],
  }
  assert.deepEqual(draftReadiness(base, 'hash'), {
    ready: true,
    reasons: [],
    nextAction: 'openspec_apply_next',
  })
  const stale = draftReadiness(base, 'other')
  assert.equal(stale.ready, false)
  assert.match(stale.reasons.join(' '), /artifacts changed/)
  const blocked = draftReadiness({
    ...base,
    rounds: [{ round: 1, verdict: 'changes-requested', report: { path: 'report.json' } }],
    findings: [finding()],
  }, 'hash')
  assert.equal(blocked.ready, false)
  const staleOpen = draftReadiness({
    ...base,
    objectHash: 'old',
    findings: [finding({ status: 'open' })],
  }, 'new')
  assert.match(staleOpen.nextAction, /action=dispose/)
  const fixedOpen = draftReadiness({
    ...base,
    findings: [finding({ status: 'fixed' }), finding({ id: 'R1-02', severity: 'minor', status: 'open' })],
  }, 'hash')
  assert.match(fixedOpen.nextAction, /action=dispose/)
  const waived = draftReadiness({
    ...base,
    findings: [finding({ status: 'waived', approvedBy: 'user', waiver: 'ok' })],
  }, 'hash')
  assert.equal(waived.ready, true)
})

test('readiness uses the pass criteria threshold', () => {
  const record = {
    state: 'in-review',
    objectHash: 'hash',
    criteria: { passCriteria: 'minor', allowDeferred: true, allowRejected: true },
    rounds: [{ round: 1, verdict: 'pass', report: { path: 'report.json' } }],
    findings: [finding({ id: 'R1-01', severity: 'nit', status: 'open' })],
  }
  assert.equal(draftReadiness(record, 'hash').ready, true)
  const inThreshold = {
    ...record,
    findings: [finding({ id: 'R1-02', severity: 'minor', status: 'open' })],
  }
  assert.equal(draftReadiness(inThreshold, 'hash').ready, false)
})

test('report verdicts follow the pass criteria threshold', () => {
  const nit = { ...finding({ severity: 'nit' }), status: undefined }
  const minor = { ...finding({ severity: 'minor' }), status: undefined }
  const reportOf = (verdict, findings) => ({
    verdict, summary: 'summary', findings, verifications: [], outOfScope: [], residualRisks: [],
  })
  const options = { round: 1, roundToken: 1, seq: 1, findings: [], kind: 'draft', passCriteria: 'minor' }
  assert.doesNotThrow(() => assertReport(reportOf('pass', [nit]), options))
  assert.throws(
    () => assertReport(reportOf('pass', [minor]), options),
    /pass verdict has unresolved findings at or above pass criteria minor/,
  )
  assert.doesNotThrow(() => assertReport(reportOf('changes-requested', [minor]), options))
  assert.throws(
    () => assertReport(reportOf('changes-requested', [nit]), options),
    /changes-requested verdict needs an unresolved finding at or above pass criteria minor/,
  )
})

test('a blocked report with no finding names the next round', () => {
  for (const kind of ['draft', 'apply']) {
    for (const mode of ['self', 'reviewer']) {
      const record = {
        review: kind,
        mode,
        state: 'in-review',
        objectHash: 'hash',
        rounds: [{ round: 1, objectHash: 'hash', verdict: 'blocked', report: { path: 'report.json' } }],
        findings: [],
      }
      const readiness = draftReadiness(record, 'hash', kind)
      assert.equal(readiness.ready, false, `${kind} ${mode} is not ready`)
      assert.equal(readiness.nextAction, `openspec_review action=resume review=${kind}`)
      if (kind === 'apply') assert.match(readiness.reasons.join(' '), /verdict is blocked/)
    }
  }
})

test('a changes-requested round whose findings are all verified names the next round', () => {
  const record = {
    review: 'apply',
    mode: 'reviewer',
    state: 'in-review',
    objectHash: 'hash',
    rounds: [
      { round: 1, objectHash: 'hash', verdict: 'changes-requested', report: { path: 'one.json' } },
      { round: 2, objectHash: 'hash', verdict: 'changes-requested', report: { path: 'two.json' } },
    ],
    findings: [finding({ id: 'R1-01', status: 'verified', firstRound: 1, verifiedInRound: 2 })],
  }
  const readiness = draftReadiness(record, 'hash', 'apply')
  assert.equal(readiness.ready, false)
  assert.match(readiness.reasons.join(' '), /the latest report verdict is changes-requested/)
  assert.equal(readiness.nextAction, 'openspec_review action=resume review=apply')
})

test('a blocking length result gates readiness and names resume', () => {
  const length = {
    limit: 500,
    blocking: true,
    issues: [{
      kind: 'modified-growth',
      spec: 'notes',
      path: 'specs/notes/spec.md',
      requirement: 'Stored notes',
      operation: 'MODIFIED',
      length: 656,
      baseline: 455,
    }],
    legacy: [],
  }
  const reported = {
    review: 'draft',
    state: 'in-review',
    objectHash: 'hash',
    mode: 'reviewer',
    rounds: [{ round: 1, verdict: 'pass', report: { path: 'report.json' } }],
    findings: [],
    length,
  }
  const blocked = draftReadiness(reported, 'hash', 'draft')
  assert.equal(blocked.ready, false)
  assert.match(blocked.reasons.join(' '), /requirement description gate/)
  assert.equal(blocked.nextAction, 'openspec_review action=resume review=draft')

  const unreported = draftReadiness({ ...reported, rounds: [] }, 'hash', 'draft')
  assert.equal(unreported.nextAction, 'openspec_review action=wait')
  const self = draftReadiness({ ...reported, rounds: [], mode: 'self' }, 'hash', 'draft')
  assert.equal(self.nextAction, 'openspec_review action=self-report')

  const open = draftReadiness({
    ...reported,
    findings: [finding({ status: 'open' })],
  }, 'hash', 'draft')
  assert.equal(open.nextAction, 'openspec_review action=dispose review=draft')

  const started = draftReadiness(reported, 'hash', 'draft', { applyStarted: true })
  assert.equal(started.ready, true)
  assert.doesNotMatch(started.reasons.join(' '), /requirement description gate/)
})

test('the draft brief renders the requirement length section', () => {
  const { root, changeRoot } = changeFixture()
  const object = draftObject(changeRoot, 'goal')
  const brief = buildDraftBrief({
    change: 'demo',
    objectHash: object.objectHash,
    intentHash: object.intentHash,
    files: object.files,
    projectRoot: root,
    round: 1,
    requirementLength: {
      limit: 500,
      blocking: true,
      issues: [{
        kind: 'modified-growth',
        spec: 'notes',
        path: 'specs/notes/spec.md',
        requirement: 'Stored notes',
        operation: 'MODIFIED',
        length: 656,
        baseline: 455,
      }],
      legacy: [],
    },
  })
  assert.match(brief, /## Requirement length/)
  assert.match(brief, /Stored notes/)
  assert.match(brief, /656/)
  assert.match(brief, /455/)
  assert.match(brief, /Do not compress/)
})

test('a blocking execution result gates readiness and names resume', () => {
  const execution = {
    blocking: true,
    issues: [{
      kind: 'path',
      reason: 'missing-path',
      path: 'test/missing.test.mjs',
      line: 3,
      task: '1.3',
    }],
  }
  const reported = {
    review: 'draft',
    state: 'in-review',
    objectHash: 'hash',
    mode: 'reviewer',
    rounds: [{ round: 1, verdict: 'pass', report: { path: 'report.json' } }],
    findings: [],
    execution,
  }
  const blocked = draftReadiness(reported, 'hash', 'draft')
  assert.equal(blocked.ready, false)
  assert.match(blocked.reasons.join(' '), /draft execution preflight/)
  assert.equal(blocked.nextAction, 'openspec_review action=resume review=draft')

  const unreported = draftReadiness({ ...reported, rounds: [] }, 'hash', 'draft')
  assert.equal(unreported.nextAction, 'openspec_review action=wait')
  const self = draftReadiness({ ...reported, rounds: [], mode: 'self' }, 'hash', 'draft')
  assert.equal(self.nextAction, 'openspec_review action=self-report')

  const open = draftReadiness({
    ...reported,
    findings: [finding({ status: 'open' })],
  }, 'hash', 'draft')
  assert.equal(open.nextAction, 'openspec_review action=dispose review=draft')

  const started = draftReadiness(reported, 'hash', 'draft', { applyStarted: true })
  assert.equal(started.ready, true)
  assert.doesNotMatch(started.reasons.join(' '), /draft execution preflight/)
})

test('the draft brief renders the execution preflight section', () => {
  const { root, changeRoot } = changeFixture()
  const object = draftObject(changeRoot, 'goal')
  const brief = buildDraftBrief({
    change: 'demo',
    objectHash: object.objectHash,
    intentHash: object.intentHash,
    files: object.files,
    projectRoot: root,
    round: 1,
    execution: {
      blocking: true,
      issues: [{
        kind: 'path',
        reason: 'missing-path',
        path: 'test/missing.test.mjs',
        line: 3,
        task: '1.3',
      }],
    },
  })
  assert.match(brief, /## Execution preflight/)
  assert.match(brief, /test\/missing\.test\.mjs/)
  assert.match(brief, /openspec_review action=resume review=draft/)
})

test('finding summaries count statuses and blockers', () => {
  const summary = summarizeFindings([
    finding({ status: 'open' }),
    finding({ id: 'R1-02', severity: 'minor', status: 'deferred' }),
    finding({ id: 'R1-03', severity: 'minor', status: 'verified', firstRound: 1, verifiedInRound: 2 }),
  ])
  assert.equal(summary.total, 3)
  assert.equal(summary.open, 1)
  assert.equal(summary.deferred, 1)
  assert.equal(summary.verified, 1)
  assert.equal(summary.blocking, 1)
  const terminal = summarizeFindings([
    finding({ id: 'R1-04', severity: 'minor', status: 'verified-deferred', firstRound: 1, verifiedInRound: 2 }),
    finding({ id: 'R1-05', severity: 'minor', status: 'verified-rejected', firstRound: 1, verifiedInRound: 2 }),
  ])
  assert.equal(terminal.verifiedDeferred, 1)
  assert.equal(terminal.verifiedRejected, 1)
  assert.equal(terminal.blocking, 0)
})

test('a non-default threshold changes blocking and a ready open below-threshold finding still asks for dispose', () => {
  const findings = [
    finding({ id: 'R1-01', severity: 'nit', status: 'open' }),
    finding({ id: 'R1-02', severity: 'minor', status: 'open' }),
  ]
  const atMinor = summarizeFindings(findings, 'minor')
  assert.equal(atMinor.blocking, 1)
  assert.equal(summarizeFindings(findings, 'nit').blocking, 2)
  const record = {
    review: 'draft',
    state: 'in-review',
    objectHash: 'hash',
    rounds: [{ round: 1, objectHash: 'hash', verdict: 'pass', report: { path: 'round-1/report.json' } }],
    findings: [finding({ id: 'R1-01', severity: 'nit', status: 'open' })],
    criteria: { passCriteria: 'major', allowDeferred: true, allowRejected: true },
  }
  const readiness = draftReadiness(record, 'hash', 'draft')
  assert.equal(readiness.ready, true)
  assert.match(readiness.nextAction, /openspec_review action=dispose review=draft/)
  const frozen = draftReadiness(record, 'hash', 'draft', {
    applyStarted: true,
    readyAction: 'openspec_review action=status review=apply',
  })
  assert.equal(frozen.ready, true)
  assert.equal(frozen.nextAction, 'openspec_review action=status review=apply')
})

test('recordFinding keeps the report fields and starts open', () => {
  const recorded = recordFinding(finding(), 1, 1)
  assert.equal(recorded.status, 'open')
  assert.equal(recorded.firstRound, 1)
  assert.equal(recorded.rule, 'A rule')
})

test('policy helpers lock, read and remove one change', () => {
  const root = temp()
  mkdirSync(join(root, 'openspec'))
  const resolveModel = () => ({ provider: 'deepseek', model: 'deepseek-flash', reasoningEffort: 'max' })
  const locked = ensurePolicy({
    projectRoot: root,
    change: 'demo',
    store: undefined,
    config: reviewConfigOf({ draft: { enabled: true, waitMinutes: 20 } }),
    source: sourceOf(),
    gitEnabled: false,
    lockedBy: 'new-change',
    resolveModel,
  })
  assert.equal(locked.created, true)
  assert.equal(locked.policy.schemaVersion, 4)
  assert.equal(locked.policy.source.path, 'openspec/reviews.json')
  assert.equal(locked.policy.reviews.draft.waitMinutes, 20)
  assert.deepEqual(locked.policy.reviews.draft.reviewerModel, {
    source: 'inherit', provider: 'deepseek', model: 'deepseek-flash', reasoningEffort: 'max',
  })
  assert.equal(draftEnabled(locked.policy), true)
  assert.deepEqual(policyDraft({}), {
    enabled: false,
    reviewers: 0,
    waitMinutes: 15,
    reviewerModel: { source: 'inherit' },
    passCriteria: 'major',
    allowDeferred: true,
    allowRejected: true,
  })
  const again = ensurePolicy({
    projectRoot: root,
    change: 'demo',
    config: reviewConfigOf({ draft: { enabled: false } }),
    source: sourceOf(),
    gitEnabled: false,
    lockedBy: 'first-review',
    resolveModel,
  })
  assert.equal(again.created, false)
  assert.equal(again.policy.reviews.draft.enabled, true)
  removePolicy(locked.directory)
  assert.equal(readPolicy(locked.directory), undefined)
})

test('a policy locks every entry object and the pipeline', () => {
  const parsed = normalizeReviewDocument({
    profiles: {
      dir: {
        object: 'directory',
        enabled: true,
        reviewers: 0,
        waitMinutes: 15,
        reviewerModel: { source: 'inherit' },
        passCriteria: 'nit',
        allowDeferred: false,
      },
      tree: {
        object: 'tree', enabled: true, reviewers: 1, waitMinutes: 20, reviewerModel: { source: 'inherit' },
      },
      pr: {
        object: 'tree', enabled: true, reviewers: 1, waitMinutes: 10, reviewerModel: { source: 'inherit' },
      },
    },
    reviews: { draft: 'dir', apply: 'tree', pr: 'pr' },
    pipeline: { beforeApply: 'draft', beforeArchive: 'apply' },
  }).value
  const source = {
    path: 'openspec/reviews.json',
    sha256: 'abc',
    entries: { draft: 'dir', apply: 'tree', pr: 'pr' },
    pipeline: { beforeApply: 'draft', beforeArchive: 'apply' },
  }
  const resolveModel = () => ({ provider: 'deepseek', model: 'deepseek-flash' })
  const policy = buildPolicy({
    change: 'demo', config: parsed, source, gitEnabled: true, lockedBy: 'test', resolveModel,
  })
  assert.equal(policy.schemaVersion, 4)
  assert.deepEqual(policy.pipeline, { beforeApply: 'draft', beforeArchive: 'apply' })
  assert.equal(policy.reviews.draft.object, 'directory')
  assert.equal(policy.reviews.apply.object, 'tree')
  assert.equal(policy.reviews.pr.object, 'tree')
  assert.equal(policy.reviews.pr.reviewers, 1)
  assert.equal(policy.reviews.draft.passCriteria, 'nit')
  assert.equal(policy.reviews.draft.allowDeferred, false)
  assert.equal(policy.reviews.draft.allowRejected, true)
  assert.equal(policy.reviews.apply.passCriteria, 'major')
  assert.equal(policy.reviews.pr.allowDeferred, true)
  assert.deepEqual(policy.source, source)
  const changed = buildPolicy({
    change: 'demo',
    config: { ...parsed, pipeline: { beforeApply: 'draft', beforeArchive: 'pr' } },
    source,
    gitEnabled: true,
    lockedBy: 'test',
    resolveModel,
  })
  assert.notEqual(policy.configHash, changed.configHash)
})

test('a legacy policy reads default entries without rewriting its bytes', () => {
  const root = temp()
  const directory = join(root, 'openspec', '.review', 'local#demo')
  mkdirSync(directory, { recursive: true })
  const file = join(directory, 'policy.json')
  writeFileSync(file, `${JSON.stringify({
    schemaVersion: 2,
    change: 'demo',
    reviews: { draft: { enabled: true, reviewers: 0, waitMinutes: 15 } },
  }, null, 2)}\n`)
  const before = readFileSync(file, 'utf8')
  const policy = readPolicy(directory)
  assert.equal(policy.schemaVersion, 2)
  assert.deepEqual(policyDraft(policy), {
    enabled: true,
    reviewers: 0,
    waitMinutes: 15,
    reviewerModel: { source: 'inherit' },
    passCriteria: 'major',
    allowDeferred: true,
    allowRejected: true,
  })
  assert.equal(policyApply(policy).enabled, false)
  assert.equal(policyApply(policy).passCriteria, 'major')
  assert.equal(resolveEntry(policy, 'draft').object, 'directory')
  assert.deepEqual(pipelineOf(policy), { beforeApply: 'draft', beforeArchive: 'apply' })
  assert.equal(needsPolicySupplement(policy), true)
  assert.equal(readFileSync(file, 'utf8'), before)
})

test('a supplied configuration supplements a legacy policy once', () => {
  const root = temp()
  const directory = join(root, 'openspec', '.review', 'local#demo')
  mkdirSync(directory, { recursive: true })
  const file = join(directory, 'policy.json')
  const legacy = {
    schemaVersion: 2,
    change: 'demo',
    reviews: { draft: { enabled: true, reviewers: 0, waitMinutes: 15 } },
  }
  writeFileSync(file, `${JSON.stringify(legacy, null, 2)}\n`)
  const config = normalizeReviewDocument({
    profiles: {
      dir: {
        object: 'directory', enabled: true, reviewers: 0, waitMinutes: 15, reviewerModel: { source: 'inherit' },
      },
      tree: {
        object: 'tree', enabled: true, reviewers: 1, waitMinutes: 20, reviewerModel: { source: 'inherit' },
      },
    },
    reviews: { draft: 'dir', apply: 'tree' },
    pipeline: { beforeApply: 'draft', beforeArchive: 'apply' },
  }).value
  const resolveModel = () => ({ provider: 'deepseek', model: 'deepseek-flash' })
  const added = supplementPolicy(directory, legacy, { config, resolveModel })
  assert.equal(added.schemaVersion, 4)
  assert.deepEqual(added.pipeline, { beforeApply: 'draft', beforeArchive: 'apply' })
  assert.equal(added.reviews.apply.object, 'tree')
  assert.equal(added.reviews.apply.reviewers, 1)
  assert.deepEqual(added.reviews.apply.reviewerModel, {
    source: 'inherit', provider: 'deepseek', model: 'deepseek-flash',
  })
  assert.equal(added.reviews.apply.passCriteria, 'major')
  assert.equal(added.reviews.apply.allowDeferred, true)
  assert.equal(added.reviews.apply.allowRejected, true)
  assert.equal(added.reviews.draft.object, undefined)
  assert.equal('source' in added, false)
  const after = readFileSync(file, 'utf8')
  const again = supplementPolicy(directory, readPolicy(directory), { config, resolveModel })
  assert.equal(again.schemaVersion, 4)
  assert.equal(readFileSync(file, 'utf8'), after)
})

test('a policy refuses a pipeline role with the wrong object', () => {
  const bad = {
    entries: {
      draft: {
        object: 'tree', enabled: true, reviewers: 0, waitMinutes: 15, reviewerModel: { source: 'inherit' },
      },
      apply: {
        object: 'tree', enabled: true, reviewers: 0, waitMinutes: 15, reviewerModel: { source: 'inherit' },
      },
    },
    reviews: { draft: 'x', apply: 'y' },
    pipeline: { beforeApply: 'draft', beforeArchive: 'apply' },
  }
  assert.throws(
    () => buildPolicy({
      change: 'demo', config: bad, source: undefined, gitEnabled: true, lockedBy: 'test',
      resolveModel: () => ({ provider: 'p', model: 'm' }),
    }),
    /pipeline\.beforeApply names entry "draft".*must be a "directory" entry/,
  )
})

test('requireReviewConfig refuses a failed read with its issues', () => {
  assert.equal(requireReviewConfig({ ok: true, value: { draft: {} } }).ok, true)
  assert.throws(
    () => requireReviewConfig({ ok: false, issues: [{ message: 'a' }, { message: 'b' }] }),
    /a; b/,
  )
  assert.throws(() => requireReviewConfig({ ok: false }), /could not be read/)
})

test('a v1 policy without a source stays readable and unrewritten', () => {
  const root = temp()
  const directory = join(root, 'openspec', '.review', 'local#legacy')
  mkdirSync(directory, { recursive: true })
  const legacy = {
    schemaVersion: 1,
    change: 'legacy',
    reviews: {
      draft: { enabled: true, reviewers: 0, waitMinutes: 15, reviewerModel: { source: 'inherit', provider: 'p', model: 'm' } },
    },
  }
  writeJsonAtomic(join(directory, 'policy.json'), legacy)
  const read = readPolicy(directory)
  assert.equal(read.schemaVersion, 1)
  assert.equal(read.source, undefined)
  assert.equal(draftEnabled(read), true)
})

test('the draft object rejects a missing required artifact and empty specs', () => {
  const { changeRoot } = changeFixture()
  rmSync(join(changeRoot, 'tasks.md'))
  assert.throws(() => draftObject(changeRoot, 'goal'), /needs tasks\.md/)

  const second = changeFixture()
  rmSync(join(second.changeRoot, 'specs'), { recursive: true, force: true })
  assert.throws(() => draftObject(second.changeRoot, 'goal'), /at least one spec/)
})

test('the brief lists a related main spec when it exists', () => {
  const { root, changeRoot } = changeFixture()
  mkdirSync(join(root, 'openspec', 'specs', 'theme'), { recursive: true })
  writeFileSync(join(root, 'openspec', 'specs', 'theme', 'spec.md'), '# Main\n')
  const object = draftObject(changeRoot, 'goal')
  const brief = buildDraftBrief({
    change: 'demo',
    objectHash: object.objectHash,
    intentHash: object.intentHash,
    files: object.files,
    projectRoot: root,
    round: 1,
  })
  assert.match(brief, /Related main specs/)
  assert.match(brief, /openspec\/specs\/theme\/spec\.md/)
})

test('report validation covers unknown ids, duplicates and verdict conflicts', () => {
  const existing = [finding({ status: 'fixed' })]
  assert.throws(
    () => assertReport({ verdict: 'pass', summary: 'ok', findings: [], verifications: [{ id: 'R1-01', status: 'still-open', evidence: 'x' }] }, { round: 1, findings: [] }),
    /unknown finding/,
  )
  assert.throws(
    () => assertReport({
      verdict: 'pass', summary: 'ok', findings: [],
      verifications: [
        { id: 'R1-01', status: 'still-open', evidence: 'x' },
        { id: 'R1-01', status: 'still-open', evidence: 'y' },
      ],
    }, { round: 1, findings: existing }),
    /more than once/,
  )
  assert.doesNotThrow(
    () => assertReport({ verdict: 'pass', summary: 'ok', findings: [], outOfScope: ['1', '2', '3', '4', '5'] }, { round: 1, findings: [] }),
  )
  assert.throws(
    () => assertReport({ verdict: 'pass', summary: 'ok', findings: [], verifications: [{ id: 'R1-01', status: 'verified-fixed', evidence: 'x' }] }, { round: 1, findings: [finding({ status: 'open' })] }),
    /not fixed/,
  )
  for (const status of ['open', 'deferred', 'rejected']) {
    assert.throws(
      () => assertReport({ verdict: 'changes-requested', summary: 'ok', findings: [], verifications: [{ id: 'R1-01', status: 'verified-fixed', evidence: 'x' }] }, { round: 2, findings: [finding({ status })], kind: 'draft' }),
      new RegExp(`${status}.*action=dispose review=draft.*status=fixed`),
    )
  }
  assert.doesNotThrow(
    () => assertReport({ verdict: 'pass', summary: 'ok', findings: [], verifications: [] }, { round: 1, findings: [], kind: 'draft' }),
  )
  for (const status of ['verified', 'waived']) {
    try {
      assertReport({ verdict: 'pass', summary: 'ok', findings: [], verifications: [{ id: 'R1-01', status: 'verified-fixed', evidence: 'x' }] }, { round: 2, findings: [finding({ status })] })
      assert.fail(`expected the ${status} refusal`)
    } catch (error) {
      assert.match(error.message, new RegExp(`already ${status}.*closed`))
      assert.doesNotMatch(error.message, /action=dispose/)
    }
  }
})

test('verification transitions and dispositions cover every status', () => {
  const fixed = finding({ status: 'fixed' })
  const verified = applyVerificationsTo([fixed], [{ id: 'R1-01', status: 'verified-fixed', evidence: 'ok' }], 2, 2)
  assert.equal(verified[0].status, 'verified')
  assert.equal(verified[0].verifiedInRound, 2)
  const regressed = applyVerificationsTo([fixed], [{ id: 'R1-01', status: 'regressed', evidence: 'bad' }], 2, 2)
  assert.equal(regressed[0].status, 'open')
  assert.equal(regressed[0].lastVerification, 'regressed')

  const rejected = finding({ id: 'R1-02', severity: 'minor' })
  assert.throws(() => disposeFinding(rejected, { status: 'rejected' }), /needs a note/)
  disposeFinding(rejected, { status: 'rejected', note: 'not a defect' })
  assert.equal(rejected.status, 'rejected')

  const deferred = finding({ id: 'R1-03', severity: 'minor', status: 'deferred' })
  const acceptedDeferred = applyVerificationsTo(
    [deferred],
    [{ id: 'R1-03', status: 'verified-deferred', evidence: 'agreed' }],
    2,
    2,
  )
  assert.equal(acceptedDeferred[0].status, 'verified-deferred')
  assert.equal(acceptedDeferred[0].verifiedInRound, 2)
  const reopened = applyVerificationsTo(
    [{ ...acceptedDeferred[0] }],
    [{ id: 'R1-03', status: 'still-open', evidence: 'changed' }],
    3,
    3,
  )
  assert.equal(reopened[0].status, 'open')
  const acceptedRejected = applyVerificationsTo(
    [{ ...rejected }],
    [{ id: 'R1-02', status: 'verified-rejected', evidence: 'agreed' }],
    2,
    2,
  )
  assert.equal(acceptedRejected[0].status, 'verified-rejected')
  const notDeferred = finding({ id: 'R1-10', severity: 'minor', status: 'fixed' })
  assert.throws(
    () => assertReport({
      verdict: 'pass',
      summary: 'ok',
      findings: [],
      verifications: [{ id: 'R1-10', status: 'verified-deferred', evidence: 'x' }],
    }, { round: 2, findings: [notDeferred] }),
    /must dispose it with openspec_review action=dispose review=draft status=deferred/,
  )
  const pendingDeferred = finding({ id: 'R1-11', severity: 'minor', status: 'deferred' })
  assert.throws(
    () => assertReport({
      verdict: 'pass',
      summary: 'ok',
      findings: [],
      verifications: [{ id: 'R1-11', status: 'verified-rejected', evidence: 'x' }],
    }, { round: 2, findings: [pendingDeferred] }),
    /must dispose it with openspec_review action=dispose review=draft status=rejected/,
  )
})

test('a reviewer waiver covers only the round it was approved for', () => {
  const waived = { slot: 1, round: 1, objectHash: 'hash', reason: null, waiver: 'ok', approvedBy: 'user', at: 'now' }
  const base = {
    state: 'in-review',
    review: 'draft',
    mode: 'reviewer',
    objectHash: 'hash',
    findings: [],
    reviewerWaived: waived,
  }
  const unreported = { round: 1, objectHash: 'hash' }
  const blocked = (round, objectHash, verdict) => ({ round, objectHash, verdict, report: { path: 'report.json' } })

  // The waived round still passes without a report and still needs a passing verdict.
  assert.equal(reviewerWaiverCovers({ ...base, rounds: [unreported] }), true)
  assert.deepEqual(draftReadiness({ ...base, rounds: [unreported] }, 'hash'), {
    ready: true,
    reasons: [],
    nextAction: 'openspec_apply_next',
  })
  const onWaivedRound = draftReadiness({ ...base, rounds: [blocked(1, 'hash', 'blocked')] }, 'hash')
  assert.equal(onWaivedRound.ready, false)
  assert.match(onWaivedRound.reasons.join(' '), /verdict is blocked/)

  // A later round needs its own passing report.
  for (const verdict of ['blocked', 'changes-requested']) {
    const later = draftReadiness({ ...base, objectHash: 'next', rounds: [unreported, blocked(2, 'next', verdict)] }, 'next')
    assert.equal(later.ready, false, verdict)
    // A blocked report on a draft states that nothing was reviewed, so it is an
    // unreported attempt rather than a verdict the waiver can name.
    assert.deepEqual(later.reasons, [verdict === 'blocked'
      ? 'no review report has been recorded'
      : `the latest report verdict is ${verdict}`])
    assert.doesNotMatch(later.nextAction, /apply_next/)
  }
  const missing = draftReadiness({ ...base, objectHash: 'next', rounds: [unreported, { round: 2, objectHash: 'next' }] }, 'next')
  assert.equal(missing.ready, false)
  assert.deepEqual(missing.reasons, ['no review report has been recorded'])
  assert.equal(missing.nextAction, 'openspec_review action=wait')

  // The same round bound to another object is not the waived report either.
  assert.equal(reviewerWaiverCovers({ ...base, rounds: [{ round: 1, objectHash: 'next' }] }), false)
  assert.equal(reviewerWaiverCovers({ ...base, reviewerWaived: undefined, rounds: [unreported] }), false)
  // A null waiver is an absent waiver, not a crash.
  assert.equal(reviewerWaiverCovers({ ...base, reviewerWaived: null, rounds: [unreported] }), false)
  assert.equal(draftReadiness({ ...base, reviewerWaived: null, rounds: [unreported] }, base.objectHash).ready, false)

  // A waiver recorded before it carried its round keeps the scope it was approved under.
  assert.equal(reviewerWaiverCovers({ ...base, reviewerWaived: { ...waived, round: undefined }, rounds: [unreported] }), true)
  assert.equal(reviewerWaiverCovers({ ...base, reviewerWaived: { ...waived, round: undefined }, rounds: [{ round: 2, objectHash: 'next' }] }), true)
})

test('readiness reports abandoned, empty and deferred blockers', () => {
  const abandoned = draftReadiness({ state: 'abandoned', rounds: [], findings: [] }, 'hash')
  assert.equal(abandoned.ready, false)
  assert.match(abandoned.reasons.join(' '), /abandoned/)
  assert.equal(abandoned.nextAction, 'openspec_new_change')
  // An abandoned record is terminal, so the entry action of the attempt state
  // never wins: neither an unreported latest round nor a blocked report may
  // point the caller at wait, self-report, resume or dispose.
  const abandonedUnreported = draftReadiness({
    state: 'abandoned',
    objectHash: 'hash',
    rounds: [{ round: 1, objectHash: 'hash' }],
    findings: [],
  }, 'hash')
  assert.equal(abandonedUnreported.nextAction, 'openspec_new_change')
  const abandonedBlocked = draftReadiness({
    state: 'abandoned',
    objectHash: 'hash',
    rounds: [{ round: 1, objectHash: 'hash', verdict: 'blocked', report: { path: 'report.json' } }],
    findings: [],
  }, 'hash')
  assert.equal(abandonedBlocked.nextAction, 'openspec_new_change')
  assert.doesNotMatch(abandonedBlocked.nextAction, /resume|dispose|wait/)
  const empty = draftReadiness({ state: 'in-review', rounds: [], findings: [] }, 'hash')
  assert.equal(empty.ready, false)
  assert.match(empty.reasons.join(' '), /no review report/)
  const deferred = draftReadiness({
    state: 'in-review',
    objectHash: 'hash',
    rounds: [{ round: 1, verdict: 'pass', report: { path: 'report.json' } }],
    findings: [finding({ status: 'deferred', note: 'later' })],
  }, 'hash')
  assert.equal(deferred.ready, false)
  const fixed = draftReadiness({
    state: 'in-review',
    objectHash: 'hash',
    rounds: [{ round: 1, verdict: 'pass', report: { path: 'report.json' } }],
    findings: [finding({ status: 'fixed' })],
  }, 'hash')
  assert.equal(fixed.ready, false)
  assert.match(fixed.nextAction, /openspec_review action=resume review=draft/)

  const stale = draftReadiness({
    state: 'in-review',
    objectHash: 'old',
    rounds: [{ round: 1, verdict: 'pass', report: { path: 'report.json' } }],
    findings: [],
  }, 'new', 'apply')
  assert.equal(stale.ready, false)
  assert.match(stale.nextAction, /openspec_review action=resume review=apply/)

  const disposable = draftReadiness({
    state: 'in-review',
    objectHash: 'hash',
    rounds: [{ round: 1, verdict: 'changes-requested', report: { path: 'report.json' } }],
    findings: [finding({ status: 'open' })],
  }, 'hash')
  assert.equal(disposable.nextAction, 'openspec_review action=dispose review=draft')

  const oldIssue = draftReadiness({
    state: 'in-review',
    objectHash: 'hash',
    rounds: [{ round: 1, verdict: 'pass', report: { path: 'report.json' } }],
    findings: [finding({
      id: 'R1-04',
      severity: 'minor',
      status: 'verified',
      verifiedInRound: 2,
      firstRound: 1,
      issue: '#12',
    })],
  }, 'hash')
  assert.equal(oldIssue.ready, true)
})

test('store helpers read files, detect git and write JSON', () => {
  const root = temp()
  assert.equal(isGitRepository(root), false)
  assert.equal(gitCommit(root), undefined)
  assert.equal(isFile(join(root, 'none')), false)
  writeJsonAtomic(join(root, 'a.json'), { ok: true })
  assert.deepEqual(readJson(join(root, 'a.json')), { ok: true })
  writeFileSync(join(root, 'bad.json'), '{')
  assert.throws(() => readJson(join(root, 'bad.json')), /cannot parse/)
  assert.equal(readText(join(root, 'missing')), undefined)
})

test('report validation covers every malformed shape', () => {
  const base = { verdict: 'pass', summary: 'ok', findings: [] }
  assert.throws(() => assertReport(null, { round: 1, findings: [] }), /must be an object/)
  assert.throws(() => assertReport({ ...base, summary: '' }, { round: 1, findings: [] }), /summary/)
  assert.throws(() => assertReport({ ...base, findings: null }, { round: 1, findings: [] }), /findings must be an array/)
  assert.throws(() => assertReport({ ...base, findings: [null] }, { round: 1, findings: [] }), /not an object/)
  assert.throws(() => assertReport({ ...base, findings: [finding({ id: 'R2-01' })] }, { round: 1, findings: [] }), /must match/)
  assert.throws(() => assertReport({ ...base, findings: [finding({ severity: 'bad' })] }, { round: 1, findings: [] }), /unknown severity/)
  assert.throws(() => assertReport({ ...base, findings: [finding({ axis: 'bad' })] }, { round: 1, findings: [] }), /unknown axis/)
  assert.throws(() => assertReport({ ...base, findings: [finding({ location: '' })] }, { round: 1, findings: [] }), /location/)
  assert.throws(() => assertReport({ ...base, findings: [finding(), finding()] }, { round: 1, findings: [] }), /appears more than once/)
  assert.throws(() => assertReport({ ...base, verifications: null }, { round: 1, findings: [] }), /verifications must be an array/)
  assert.throws(() => assertReport({ ...base, verifications: [null] }, { round: 1, findings: [] }), /not an object/)
  assert.throws(() => assertReport({ ...base, verifications: [{ status: 'still-open', evidence: 'x' }] }, { round: 1, findings: [] }), /has no id/)
  assert.throws(() => assertReport({ ...base, verifications: [{ id: 'R1-01', status: 'bad', evidence: 'x' }] }, { round: 1, findings: [finding()] }), /unknown status/)
  assert.throws(() => assertReport({ ...base, verifications: [{ id: 'R1-01', status: 'still-open', evidence: '' }] }, { round: 1, findings: [finding()] }), /evidence/)
  assert.throws(
    () => assertReport({ ...base, findings: [], verifications: [] }, { round: 1, findings: [finding({ status: 'fixed' })] }),
    /needs a verification/,
  )
  assert.throws(() => assertReport({ ...base, outOfScope: null }, { round: 1, findings: [] }), /outOfScope must be an array/)
})

test('readiness rejects a verification in the same round and a bad waiver', () => {
  const base = {
    state: 'in-review',
    objectHash: 'hash',
    rounds: [{ round: 1, verdict: 'pass', report: { path: 'report.json' } }],
  }
  const sameRound = draftReadiness({
    ...base,
    findings: [finding({ status: 'verified', verifiedInRound: 1 })],
  }, 'hash')
  assert.equal(sameRound.ready, false)
  assert.match(sameRound.reasons.join(' '), /later verification round/)
  const badWaiver = draftReadiness({
    ...base,
    findings: [finding({ status: 'waived' })],
  }, 'hash')
  assert.equal(badWaiver.ready, false)
  assert.match(badWaiver.reasons.join(' '), /user waiver/)
  const unknown = draftReadiness({
    ...base,
    findings: [finding({ status: 'unknown' })],
  }, 'hash')
  assert.equal(unknown.ready, false)
})

test('store helpers cover path refusal, file checks and atomic failure', () => {
  assert.throws(() => reviewKey('', ''), /change/)
  assert.throws(() => reviewKey('', '.'), /change/)
  const root = temp()
  assert.equal(isFile(join(root, 'none')), false)
  writeFileSync(join(root, 'file'), 'x')
  assert.equal(isFile(join(root, 'file')), true)
  const directory = join(root, 'as-directory')
  mkdirSync(directory)
  assert.throws(() => writeTextAtomic(directory, 'x'))
})

test('git review paths are checked and a commit resolves', () => {
  const root = temp()
  const run = (args) => {
    const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  initFixtureRepo(root)
  run(['config', 'user.email', 'test@example.com'])
  run(['config', 'user.name', 'Test'])
  writeFileSync(join(root, 'README.md'), '# Test\n')
  run(['add', 'README.md'])
  run(['commit', '-m', 'test'])
  assert.equal(isGitRepository(root), true)
  assert.match(gitCommit(root), /^[0-9a-f]{40}$/)
  ensureReviewIgnored(root)
  assert.doesNotThrow(() => assertReviewIgnored(root, join(root, 'openspec', '.review', 'local#demo')))
  assert.throws(
    () => assertReviewIgnored(root, join(root, 'outside')),
    /not ignored by git/,
  )
})

test('report text and entry counts are unbounded and deferred dispositions cover their branches', () => {
  assert.doesNotThrow(() => assertReport({
    verdict: 'pass',
    summary: 'x'.repeat(5_000),
    findings: [finding({
      severity: 'minor',
      location: 'l'.repeat(5_000),
      problem: 'p'.repeat(5_000),
      evidence: 'e'.repeat(5_000),
      suggestion: 's'.repeat(500),
      impact: 'i'.repeat(500),
      rule: 'r'.repeat(500),
      failure: 'f'.repeat(500),
    })],
    verifications: [],
    outOfScope: ['x'.repeat(500), '2', '3', '4', '5'],
    residualRisks: ['a', 'b', 'c', 'd'],
  }, { round: 1, findings: [] }))
  assert.throws(
    () => assertReport({ verdict: 'pass', summary: '  ', findings: [] }, { round: 1, findings: [] }),
    /non-empty/,
  )
  const minor = finding({ id: 'R1-02', severity: 'minor' })
  assert.throws(() => disposeFinding(minor, { status: 'deferred' }), /needs a note/)
})

test('recordFinding leaves optional blocking fields null for a minor finding', () => {
  const recorded = recordFinding(finding({ severity: 'minor', impact: undefined, rule: undefined, failure: undefined }), 1)
  assert.equal(recorded.impact, null)
  assert.equal(recorded.rule, null)
  assert.equal(recorded.failure, null)
})

test('readiness tolerates malformed rounds and findings', () => {
  const malformed = draftReadiness({
    state: 'in-review',
    objectHash: 'hash',
    rounds: 'bad',
    findings: 'bad',
  }, 'hash')
  assert.equal(malformed.ready, false)
  assert.match(malformed.reasons.join(' '), /no review report/)
})

test('apply policy helpers migrate and default', () => {
  const root = temp()
  mkdirSync(join(root, 'openspec'))
  const policy = {
    schemaVersion: 1,
    change: 'demo',
    reviews: { draft: { enabled: true, reviewers: 0, maxRounds: 3, waitMinutes: 15 } },
  }
  const directory = join(root, 'openspec', '.review', 'local#demo')
  mkdirSync(directory, { recursive: true })
  writeJsonAtomic(join(directory, 'policy.json'), policy)
  const migrated = ensureApplyPolicy(directory, policy, {
    config: reviewConfigOf({ apply: { enabled: true, waitMinutes: 20 } }),
  })
  assert.equal(migrated.reviews.apply.waitMinutes, 20)
  assert.equal(readPolicy(directory).reviews.apply.waitMinutes, 20)
  assert.deepEqual(policyApply({}), {
    enabled: false,
    reviewers: 0,
    waitMinutes: 15,
    reviewerModel: { source: 'inherit' },
    passCriteria: 'major',
    allowDeferred: true,
    allowRejected: true,
  })
})

test('a migrated apply section keeps the profile pass criteria', () => {
  const root = temp()
  const directory = join(root, 'review')
  mkdirSync(directory, { recursive: true })
  const policy = { schemaVersion: 3, reviews: { draft: { enabled: true, reviewers: 0, waitMinutes: 15 } } }
  const config = {
    apply: {
      object: 'tree', enabled: true, reviewers: 1, waitMinutes: 20,
      reviewerModel: { source: 'inherit' }, passCriteria: 'nit', allowDeferred: false, allowRejected: false,
    },
  }
  const migrated = ensureApplyPolicy(directory, policy, { config })
  assert.equal(migrated.reviews.apply.passCriteria, 'nit')
  assert.equal(migrated.reviews.apply.allowDeferred, false)
  assert.equal(migrated.reviews.apply.allowRejected, false)
})

test('git merge base resolves and fails cleanly', () => {
  const root = temp()
  const run = (args) => {
    const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  initFixtureRepo(root)
  run(['config', 'user.email', 'test@example.com'])
  run(['config', 'user.name', 'Test'])
  writeFileSync(join(root, 'a'), 'a')
  run(['add', 'a'])
  run(['commit', '-m', 'one'])
  const first = run(['rev-parse', 'HEAD'])
  writeFileSync(join(root, 'b'), 'b')
  run(['add', 'b'])
  run(['commit', '-m', 'two'])
  assert.equal(gitMergeBase(root, 'HEAD', first), first)
  assert.equal(gitMergeBase(root, 'HEAD', 'missing-ref'), undefined)
})

test('store rejects a non-string segment and a missing git tree', () => {
  assert.throws(() => assertSafeSegment(1, 'change'), /path segment/)
  const root = temp()
  assert.equal(gitTree(root, 'HEAD'), undefined)
})

test('the async review lock is exclusive and releases', async () => {
  const root = temp()
  const directory = join(root, 'review')
  await assert.doesNotReject(withReviewLockAsync(directory, 'test', async () => {}))
  await assert.rejects(
    withReviewLockAsync(directory, 'outer', async () => {
      await withReviewLockAsync(directory, 'inner', async () => {})
    }),
    /another write holds/,
  )
})

test('submitReport covers missing rounds, duplicate reports and empty findings', () => {
  const root = temp()
  const directory = join(root, 'review')
  mkdirSync(join(directory, 'round-1'), { recursive: true })
  const base = { rounds: [{ round: 1, objectHash: 'hash', startedAt: new Date().toISOString() }], findings: [] }
  assert.throws(
    () => submitReport({ directory, kind: 'draft', record: { rounds: [], findings: [] }, report: { verdict: 'pass', summary: 'ok', findings: [] }, currentHash: 'hash' }),
    /has no round/,
  )
  assert.throws(
    () => submitReport({
      directory,
      kind: 'draft',
      record: { ...base, rounds: [{ ...base.rounds[0], report: { path: 'x' } }] },
      report: { verdict: 'pass', summary: 'ok', findings: [] },
      currentHash: 'hash',
    }),
    /already has a report/,
  )
  const record = { objectHash: 'hash', rounds: [{ round: 1, objectHash: 'hash', startedAt: new Date().toISOString() }] }
  const result = submitReport({
    directory,
    kind: 'draft',
    record,
    report: { verdict: 'pass', summary: 'ok', findings: [] },
    currentHash: 'hash',
  })
  assert.equal(result.record.findings.length, 0)
  assert.equal(result.record.state, 'passed')
})

function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

function gitRoot() {
  const root = temp()
  initFixtureRepo(root, ['-b', 'main'])
  git(root, ['config', 'user.email', 'test@example.com'])
  git(root, ['config', 'user.name', 'Test'])
  return root
}

test('gitCommitPaths lists a normal commit against its first parent', () => {
  const root = gitRoot()
  writeFileSync(join(root, 'a.txt'), 'a\n')
  writeFileSync(join(root, 'b.txt'), 'b\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'first'])
  assert.deepEqual(gitCommitPaths(root, 'HEAD').sort(), ['a.txt', 'b.txt'])
  writeFileSync(join(root, 'b.txt'), 'b2\n')
  writeFileSync(join(root, 'c.txt'), 'c\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'second'])
  assert.deepEqual(gitCommitPaths(root, 'HEAD').sort(), ['b.txt', 'c.txt'])
})

test('gitCommitPaths lists the initial commit against the empty tree', () => {
  const root = gitRoot()
  writeFileSync(join(root, 'only.txt'), 'only\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'initial'])
  assert.deepEqual(gitCommitPaths(root, 'HEAD'), ['only.txt'])
})

test('gitCommitPaths compares a merge commit with its first parent', () => {
  const root = gitRoot()
  writeFileSync(join(root, 'base.txt'), 'base\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'base'])
  git(root, ['checkout', '-b', 'feature'])
  writeFileSync(join(root, 'feature.txt'), 'feature\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'feature'])
  git(root, ['checkout', 'main'])
  writeFileSync(join(root, 'main.txt'), 'main\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'main'])
  git(root, ['merge', '--no-ff', 'feature', '-m', 'merge'])
  assert.deepEqual(gitCommitPaths(root, 'HEAD').sort(), ['feature.txt'])
})

test('gitCommitPaths returns undefined for an unknown revision', () => {
  const root = gitRoot()
  writeFileSync(join(root, 'a.txt'), 'a\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'first'])
  assert.equal(gitCommitPaths(root, 'does-not-exist'), undefined)
})

test('relativeChangePath separates a project change from a store-backed one', () => {
  const root = join(tmpdir(), 'proj')
  assert.equal(relativeChangePath(root, join(root, 'openspec', 'changes', 'demo')), 'openspec/changes/demo')
  assert.equal(relativeChangePath(root, join(tmpdir(), 'store', 'changes', 'demo')), undefined)
  assert.equal(relativeChangePath(root, root), undefined)
})

test('the store seal skip warning names the change', () => {
  assert.match(storeSealSkipWarning('demo'), /store-backed change outside the project root: demo/)
})

test('diffArtifactFiles reports modified, added and removed files', () => {
  const changes = diffArtifactFiles(
    [{ path: 'design.md', sha256: 'a' }, { path: 'proposal.md', sha256: 'b' }, { path: 'tasks.md', sha256: 'c' }],
    [{ path: 'design.md', sha256: 'a2' }, { path: 'tasks.md', sha256: 'c' }, { path: 'specs/x/spec.md', sha256: 'd' }],
  )
  assert.deepEqual(changes, [
    { path: 'design.md', status: 'modified' },
    { path: 'proposal.md', status: 'removed' },
    { path: 'specs/x/spec.md', status: 'added' },
  ])
})

test('diffArtifactFiles treats a missing recorded list as all current files added', () => {
  assert.deepEqual(
    diffArtifactFiles(undefined, [{ path: 'design.md', sha256: 'a' }]),
    [{ path: 'design.md', status: 'added' }],
  )
})

test('diffArtifactFiles returns nothing when both lists are absent', () => {
  assert.deepEqual(diffArtifactFiles(undefined, undefined), [])
})

test('a legacy record keeps its old file name and is not copied', () => {
  const root = temp()
  const directory = join(root, 'review')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'apply-review.json'), `${JSON.stringify({ id: 'apply-1', change: 'demo' })}\n`)
  assert.equal(readReview(directory, 'apply').id, 'apply-1')
  assert.equal(existsSync(join(directory, 'apply-review.json')), true)
  assert.equal(existsSync(join(directory, 'pr-review.json')), false)
  assert.equal(readReview(directory, 'pr'), undefined)
})

test('round tokens parse normal numbers and extra tokens', () => {
  assert.deepEqual(parseRoundToken(2), { kind: 'normal', number: 2, token: 2 })
  assert.deepEqual(parseRoundToken('E1'), { kind: 'extra', number: 1, token: 'E1' })
  assert.equal(parseRoundToken('E0'), undefined)
  assert.equal(parseRoundToken('R1'), undefined)
  assert.equal(parseRoundToken(0), undefined)
})

test('round entries order normal and extra rounds by sequence', () => {
  const record = {
    rounds: [{ round: 1, seq: 1, objectHash: 'a' }, { round: 2, seq: 2, objectHash: 'b' }],
    extraRounds: [{ round: 'E1', seq: 3, objectHash: 'c' }],
  }
  assert.deepEqual(roundEntries(record).map((entry) => entry.round), [1, 2, 'E1'])
  assert.equal(resolveRoundEntry(record, 'E1').objectHash, 'c')
  assert.equal(latestEntry(record).round, 'E1')
})

test('extra round reports accept E ids and normal ids are refused', () => {
  const base = { verdict: 'pass', summary: 'ok', findings: [], verifications: [] }
  assert.doesNotThrow(() => assertReport(
    { ...base, findings: [finding({ id: 'E1-01', severity: 'minor' })] },
    { roundToken: 'E1', seq: 3, findings: [], kind: 'apply' },
  ))
  assert.throws(
    () => assertReport(
      { ...base, findings: [finding()] },
      { roundToken: 'E1', seq: 3, findings: [], kind: 'apply' },
    ),
    /must match E1-NN/,
  )
})

test('verifications across an extra round record the token and sequence', () => {
  const fixed = finding({ status: 'fixed' })
  const verified = applyVerificationsTo(
    [fixed],
    [{ id: 'R1-01', status: 'verified-fixed', evidence: 'ok' }],
    'E1',
    3,
  )
  assert.equal(verified[0].status, 'verified')
  assert.equal(verified[0].verifiedInRound, 3)
  assert.equal(verified[0].verifiedInRoundToken, 'E1')
})

test('a legacy record without sequence still orders rounds', () => {
  const record = { rounds: [{ round: 1, objectHash: 'a' }, { round: 2, objectHash: 'b' }] }
  assert.equal(latestEntry(record).round, 2)
  assert.equal(nextRoundSeq(record), 3)
})

test('record accessors tolerate missing and unsupported inputs', () => {
  assert.equal(latestRound(undefined), undefined)
  assert.equal(latestExtraRound({}), undefined)
  assert.equal(latestExtraRound(undefined), undefined)
  assert.equal(latestEntry({}), undefined)
  assert.equal(nextRoundSeq({}), 1)
  assert.equal(resolveRoundEntry({ rounds: [] }, 'E1'), undefined)
  assert.equal(resolveRoundEntry({ extraRounds: [] }, 9), undefined)
  assert.equal(parseRoundToken('E01'), undefined)
  assert.equal(parseRoundToken('x'), undefined)
})


test('round revisions default to empty and number upward', () => {
  const round = { round: 1 }
  assert.deepEqual(roundRevisions(round), [])
  assert.equal(nextRevisionNumber(round), 1)
  appendRevision(round, { revision: 1 })
  assert.equal(nextRevisionNumber(round), 2)
  assert.equal(revisionDirName(1), '01')
  assert.equal(revisionDirName(12), '12')
  assert.deepEqual(roundRevisions(undefined), [])
})

test('a draft attempt is archived with its brief, report and cause', () => {
  const directory = mkdtempSync(join(tmpdir(), 'openspec-flow-revision-'))
  try {
    const round = {
      round: 1,
      objectHash: 'old-object',
      artifactHash: 'old-artifact',
      artifactFiles: ['proposal.md'],
      brief: { path: 'round-1/brief.md', sha256: sha256('brief'), bytes: 5 },
      report: {
        path: 'round-1/report.json',
        sha256: sha256('report'),
        bytes: 6,
        verdict: 'blocked',
        recordedAt: '2026-01-01T00:00:00.000Z',
      },
      staleNotice: { round: 1, from: 'a', to: 'b', at: '2026-01-01T00:00:00.000Z' },
    }
    mkdirSync(join(directory, 'round-1'), { recursive: true })
    writeFileSync(join(directory, 'round-1', 'brief.md'), 'brief')
    writeFileSync(join(directory, 'round-1', 'report.json'), 'report')
    const revision = archiveDraftAttempt({ directory, round, cause: 'blocked-report' })
    assert.equal(revision.revision, 1)
    assert.equal(revision.cause, 'blocked-report')
    assert.equal(revision.report.verdict, 'blocked')
    assert.equal(revision.notice.to, 'b')
    assert.equal(readFileSync(join(directory, 'round-1', 'revisions', '01', 'brief.md'), 'utf8'), 'brief')
    assert.equal(readFileSync(join(directory, 'round-1', 'revisions', '01', 'report.json'), 'utf8'), 'report')
    const meta = JSON.parse(readFileSync(join(directory, 'round-1', 'revisions', '01', 'meta.json'), 'utf8'))
    assert.equal(meta.objectHash, 'old-object')
    assert.equal(meta.report.verdict, 'blocked')
    assert.equal(round.report, undefined)
    assert.equal(round.verdict, undefined)
    assert.equal(round.revisions.length, 1)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a record without revisions reads as empty', () => {
  const round = { round: 1, objectHash: 'a' }
  assert.deepEqual(roundRevisions(round), [])
  assert.equal(round.revisions, undefined)
})


test('a blocked draft attempt reads as unreported and names resume', () => {
  const record = {
    review: 'draft',
    state: 'in-review',
    rounds: [{
      round: 1,
      seq: 1,
      objectHash: 'hash',
      verdict: 'blocked',
      report: { path: 'round-1/report.json', verdict: 'blocked' },
    }],
    findings: [],
  }
  const readiness = draftReadiness(record, 'hash', 'draft')
  assert.equal(readiness.ready, false)
  assert.match(readiness.reasons.join(' '), /no review report has been recorded/)
  assert.doesNotMatch(readiness.reasons.join(' '), /verdict is blocked/)
  assert.equal(readiness.nextAction, 'openspec_review action=resume review=draft')
})

test('a blocked apply report keeps its verdict reason', () => {
  const record = {
    review: 'apply',
    state: 'in-review',
    rounds: [{
      round: 1,
      seq: 1,
      objectHash: 'tree',
      verdict: 'blocked',
      report: { path: 'apply-round-1/report.json', verdict: 'blocked' },
    }],
    findings: [],
  }
  const readiness = draftReadiness(record, 'tree', 'apply')
  assert.equal(readiness.ready, false)
  assert.match(readiness.reasons.join(' '), /verdict is blocked/)
})


test('archiveDraftAttempt falls back to the copied file facts', () => {
  const directory = mkdtempSync(join(tmpdir(), 'openspec-flow-revision-legacy-'))
  try {
    const round = {
      round: 2,
      objectHash: 'old-object',
      artifactHash: 'old-artifact',
      brief: { path: 'round-2/brief.md' },
      blockedReason: 'stale-object',
      staleFrom: 'from',
      staleTo: 'to',
      staleNotice: { round: 2, from: 'from', to: 'to', at: '2026-01-01T00:00:00.000Z' },
    }
    mkdirSync(join(directory, 'round-2'), { recursive: true })
    writeFileSync(join(directory, 'round-2', 'brief.md'), 'brief')
    const revision = archiveDraftAttempt({ directory, round, cause: 'object-changed' })
    assert.equal(revision.brief.sha256, sha256('brief'))
    assert.equal(revision.brief.bytes, 5)
    assert.deepEqual(revision.artifactFiles, [])
    assert.equal(revision.blockedReason, 'stale-object')
    assert.equal(revision.staleFrom, 'from')
    assert.equal(revision.staleTo, 'to')
    assert.equal(revision.notice.to, 'to')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('archiveDraftAttempt refuses a missing round and an unknown cause', () => {
  assert.throws(
    () => archiveDraftAttempt({ directory: '/nonexistent', round: null, cause: 'object-changed' }),
    /has no round attempt/,
  )
  assert.throws(
    () => archiveDraftAttempt({ directory: '/nonexistent', round: { round: 1 }, cause: 'other' }),
    /unknown draft attempt cause/,
  )
})

test('a version 3 policy whose section lacks an object needs the supplement', () => {
  const policy = {
    schemaVersion: 3,
    pipeline: { beforeApply: 'draft', beforeArchive: 'apply' },
    reviews: { draft: { enabled: true, reviewers: 0, waitMinutes: 15 } },
  }
  assert.equal(needsPolicySupplement(policy), true)
  assert.equal(needsPolicySupplement({
    schemaVersion: 4,
    pipeline: { beforeApply: 'draft', beforeArchive: 'apply' },
    reviews: { draft: { object: 'directory', enabled: true } },
  }), false)
})
