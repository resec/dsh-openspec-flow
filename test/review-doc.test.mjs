/**
 * The review document, checked against the live tools and settings.
 *
 * The document is a repository document, not a packaged asset, so nothing at
 * runtime would notice it going stale. This test reads it as text and compares
 * the names it uses with the code: tools registered by both plugin halves, the
 * `openspec_review` action list, the review defaults, the record layout and the
 * README link. Numbers and field names the document states are compared with the
 * implementation itself (the length constant, the accepted wait and extend
 * bounds, the brief's base sources, the stale-notice fields and the cross-change
 * refusal), not with a literal copy of them. A negative case proves a stale
 * name or number is reported by name.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'
import { apply as reviewerApply } from '../reviewer.js'
import { buildApplyBrief } from '../lib/review/brief.js'
import {
  DEFAULT_DIRECTORY_PROFILE,
  DEFAULT_REVIEW_CONFIG,
  DEFAULT_REVIEWER_MODEL,
  DEFAULT_TREE_PROFILE,
  DEFAULT_DRAFT_REVIEW,
  normalizeReviewDocument,
} from '../lib/review/config.js'
import { MAX_REQUIREMENT_DESCRIPTION } from '../lib/review/length.js'
import { assertReport } from '../lib/review/report.js'
import { APPLY_REVIEW_FILE, DRAFT_REVIEW_FILE } from '../lib/review/record.js'
import { LOCK_DIRECTORY_NAME, LOCK_FIELDS, LOCK_FILE_NAME } from '../lib/review/apply-lock.js'
import { REVIEW_DIRECTORY, REVIEW_IGNORE_LINE } from '../lib/review/store.js'
import { createFakeContext } from './fake-context.mjs'
import { CLI_COMMAND } from './cli-command.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const DOC_PATH = join(ROOT, 'docs', 'review.md')

/** Tools the document must name because they carry the review flow. */
const REQUIRED_TOOLS = ['openspec_review', 'openspec_reviewer', 'openspec_apply_next', 'openspec_archive']

/** Review actions the document must show, because every phase names one. */
const REQUIRED_ACTIONS = ['start', 'resume', 'wait', 'status', 'self-report', 'report', 'dispose', 'extend', 'abandon']


/**
 * Read the live names the document is checked against.
 * @returns the tool map, the review action list, the defaults and the record layout.
 */
function liveCatalog() {
  // Both review sections must be enabled for the review tool to register.
  const fake = createFakeContext({ cwd: ROOT })
  apply(fake.ctx, {
    timeoutMs: 30_000,
    reviewEnabled: true,
  })
  const reviewer = createFakeContext({ cwd: ROOT })
  reviewerApply(reviewer.ctx)
  const tools = new Map([...fake.tools, ...reviewer.tools])
  const reviewTool = fake.tools.get('openspec_review')
  assert.ok(reviewTool, 'openspec_review is registered')
  return {
    tools,
    reviewActions: reviewTool.parameters.properties.action.enum,
    defaults: {
      draft: {
        profile: DEFAULT_DIRECTORY_PROFILE,
        section: DEFAULT_REVIEW_CONFIG.profiles[DEFAULT_DIRECTORY_PROFILE],
      },
      apply: {
        profile: DEFAULT_TREE_PROFILE,
        section: DEFAULT_REVIEW_CONFIG.profiles[DEFAULT_TREE_PROFILE],
      },
      reviewerModel: DEFAULT_REVIEWER_MODEL,
    },
    record: {
      root: `openspec/${REVIEW_DIRECTORY}/`,
      draftFile: DRAFT_REVIEW_FILE,
      applyFile: APPLY_REVIEW_FILE,
      waiverFile: 'plan-change-waiver.json',
      ignore: REVIEW_IGNORE_LINE,
      lockFile: LOCK_FILE_NAME,
      lockDirectory: LOCK_DIRECTORY_NAME,
      lockFields: LOCK_FIELDS,
    },
    values: docValues(),
  }
}

/**
 * Format one default the way the document's table spells it.
 * @param value - default value.
 * @returns the cell text.
 */
function cell(value) {
  if (typeof value === 'boolean') return String(value)
  if (typeof value === 'number') return String(value)
  if (typeof value === 'object' && value !== null) {
    return `{ source: "${String(value.source)}" }`
  }
  return String(value)
}

/**
 * The fixed header fields of the apply brief; only the base source and the
 * validation report vary between the probes below.
 */
const APPLY_BRIEF_BASE = {
  round: 1,
  change: 'add-dark-mode',
  commitSha: 'a'.repeat(40),
  treeSha: 'b'.repeat(40),
  baseCommit: 'c'.repeat(40),
  baseTreeSha: 'd'.repeat(40),
  diffPath: 'review/diff.patch',
  changedPaths: [],
}

/**
 * Render one line of a freshly built apply brief.
 * @param pattern - the line to extract.
 * @param extra - brief options to vary.
 * @returns the line, without its leading bullet.
 */
function applyBriefLine(pattern, extra) {
  const brief = buildApplyBrief({ ...APPLY_BRIEF_BASE, ...extra })
  const match = pattern.exec(brief)
  assert.ok(match, `the apply brief still renders ${String(pattern)}`)
  return match[0].replace(/^- /u, '')
}

/**
 * The base sources. `line` is the wording the brief renders and `phrase` the
 * wording the document lists; the document translates the brief, so the pair
 * lives here while the rendered line is read from the brief.
 */
const BASE_SOURCES = [
  { baseSource: 'seal', line: 'seal commit', phrase: '封存 commit' },
  { baseSource: 'explicit', line: 'explicit base', phrase: '显式 `base`' },
  { line: 'merge-base', phrase: 'merge-base' },
  { baseSource: 'rebase', line: 'the current fork', phrase: '重取后的 `rebase` fork' },
]

/**
 * Read the wait bound the settings accept.
 * @returns `{ min, max }` from the diagnostic the configuration writes.
 */
function waitMinutesBounds() {
  const { issues } = normalizeReviewDocument({
    profiles: { probe: { ...DEFAULT_DRAFT_REVIEW, object: 'directory', waitMinutes: 0 } },
    reviews: { draft: 'probe' },
    pipeline: { beforeApply: 'draft', beforeArchive: 'apply' },
  })
  const message = issues.map((issue) => issue.message).join('; ')
  const match = /between (\d+) and (\d+)/u.exec(message)
  assert.ok(match, `reviews.draft.waitMinutes is bounded: ${message}`)
  return { min: Number(match[1]), max: Number(match[2]) }
}

/**
 * Read the extend bound the review tool accepts. The bound is inline in the
 * argument check, so the source is the only place that states it.
 * @returns `{ min, max }`.
 */
function extendMinutesBounds() {
  const source = readFileSync(join(ROOT, 'lib', 'tools', 'review.js'), 'utf8')
  const matches = [...source.matchAll(/minutes < (\d+) \|\| minutes > (\d+)/gu)]
  assert.equal(matches.length, 1, 'extendReview still bounds minutes in exactly one place')
  return { min: Number(matches[0][1]), max: Number(matches[0][2]) }
}

/**
 * Read the format of the brief's validation line.
 * @returns the line with the issue count replaced by `N`.
 */
function validationLineFormat() {
  const many = applyBriefLine(/^- validation: .*$/mu, {
    validation: { strict: true, issues: [{ level: 'ERROR' }, { level: 'ERROR' }, { level: 'INFO' }] },
  })
  const one = applyBriefLine(/^- validation: .*$/mu, {
    validation: { strict: true, issues: [{ level: 'ERROR' }] },
  })
  assert.match(many, /\(2 issues\)$/u)
  assert.match(one, /\(1 issue\)$/u)
  const format = many.replace(/\(\d+ issues\)$/u, '(N issues)')
  assert.ok(format.startsWith('validation: host strict pass'), format)
  return format
}

/**
 * Read the names the stale watch records on the round and on the record.
 *
 * The model is a notice on the round plus one on the record, written from the
 * watch code; reading the assignments there keeps a rename from leaving the
 * document stale without starting the watcher in a test.
 * @returns the notice field names.
 */
function staleNoticeFields() {
  const source = readFileSync(join(ROOT, 'lib', 'tools', 'review.js'), 'utf8')
  const fields = [...new Set([...source.matchAll(/(?:current|latest)\.(staleNotice|notices)\b/gu)].map((match) => match[1]))].sort()
  assert.deepEqual(fields, ['notices', 'staleNotice'], 'the stale watch still records a notice on the round and on the record')
  return fields
}

/**
 * Submit a finding that names another change and read the refusal.
 * @returns the report field the refusal points at.
 */
function crossChangeRefusal() {
  let message
  try {
    assertReport(
      {
        verdict: 'pass',
        summary: 'The planning artifacts are coherent.',
        findings: [{
          id: 'R1-02',
          severity: 'minor',
          axis: 'coherence',
          location: 'openspec/changes/other/proposal.md',
          title: 'Another change is out of scope',
          problem: 'The finding asks another change to change.',
          evidence: 'openspec/changes/other/proposal.md is not this change.',
          suggestion: 'Record the concern in outOfScope.',
        }],
        verifications: [],
        outOfScope: [],
        residualRisks: [],
      },
      { round: 1, findings: [], kind: 'draft', scope: { change: 'reviewed-change' } },
    )
  } catch (error) {
    message = error.message
  }
  assert.ok(message, 'a finding that names another change is refused')
  assert.ok(message.includes('R1-02'), `the refusal names the finding: ${message}`)
  const field = /report\.([A-Za-z]+) instead/u.exec(message)?.[1]
  assert.ok(field, `the refusal names the report field: ${message}`)
  return { field }
}

/**
 * Read the values the document states from the implementation.
 *
 * Each entry is what the code does now: the length gate's constant, the bounds
 * the settings and `extend` accept, the base sources the brief renders, the
 * validation line format, the stale-notice fields and the field a cross-change
 * refusal points at.
 * @returns the values and the document phrases they map to.
 */
function docValues() {
  return {
    requirementLengthLimit: MAX_REQUIREMENT_DESCRIPTION,
    waitMinutes: waitMinutesBounds(),
    extendMinutes: extendMinutesBounds(),
    baseSources: BASE_SOURCES.map((source) => {
      const line = applyBriefLine(/^- The base is .*$/mu, { baseSource: source.baseSource })
      assert.ok(line.includes(source.line), `the ${source.phrase} source is rendered: ${line}`)
      return source.phrase
    }),
    validationLine: validationLineFormat(),
    stale: staleNoticeFields(),
    crossChange: crossChangeRefusal(),
  }
}

/**
 * Check one document text against the live catalog.
 * @param text - the document.
 * @param spec - live names from {@link liveCatalog}.
 * @returns the problems, each naming the offending item.
 */
export function checkDocument(text, spec) {
  const problems = []
  for (const name of REQUIRED_TOOLS) {
    if (!text.includes(name)) problems.push(`missing tool ${name}`)
  }
  const mentioned = new Set(text.match(/openspec_[a-z_]+/gu) ?? [])
  for (const name of mentioned) {
    if (!spec.tools.has(name)) problems.push(`unknown tool ${name}`)
  }
  for (const action of REQUIRED_ACTIONS) {
    if (!text.includes(`"${action}"`)) problems.push(`missing action ${action}`)
  }
  // Action values are read per line, and only from lines that name
  // `openspec_review`: `openspec_reviewer` has its own read/submit/status
  // vocabulary, which is not this action list.
  for (const line of text.split('\n')) {
    if (!line.includes('openspec_review') || line.includes('openspec_reviewer')) continue
    for (const match of line.matchAll(/action"?\s*:\s*"([^"]+)"/gu)) {
      if (!spec.reviewActions.includes(match[1])) problems.push(`unknown action ${match[1]}`)
    }
  }
  for (const kind of ['draft', 'apply']) {
    const { profile, section } = spec.defaults[kind]
    for (const [key, value] of Object.entries(section)) {
      if (typeof value === 'object' && value !== null) continue
      const row = new RegExp(`^\\| \`profiles\\.${profile}\\.${key}\` \\| \`([^\`]+)\``, 'mu').exec(text)
      if (row === null) {
        problems.push(`missing config key profiles.${profile}.${key}`)
        continue
      }
      if (row[1] !== cell(value)) {
        problems.push(`stale default for profiles.${profile}.${key}: ${row[1]}, expected ${cell(value)}`)
      }
    }
  }
  // Numbers and field names below are compared with the implementation's own
  // values, so a changed limit, bound or field name turns this test red. The
  // value is read out of the document rather than asserted to appear somewhere.
  const limit = /(\d+) 字符上限/u.exec(text)
  if (limit === null) {
    problems.push('missing the requirement length limit')
  } else if (Number(limit[1]) !== spec.values.requirementLengthLimit) {
    problems.push(`stale requirement length limit: ${limit[1]}, expected ${String(spec.values.requirementLengthLimit)}`)
  }
  for (const kind of ['draft', 'apply']) {
    // The settings moved into named profiles, so the bound lives on the profile
    // the entry names rather than on a `reviews.<kind>.waitMinutes` row.
    const profile = DEFAULT_REVIEW_CONFIG.reviews[kind]
    const row = new RegExp(`^\\| \`profiles\\.${profile}\\.waitMinutes\` \\| \`[^\`]+\` \\|([^|]*)\\|`, 'mu').exec(text)
    if (row === null) {
      problems.push(`missing the wait bound row for profiles.${profile}.waitMinutes`)
      continue
    }
    const bound = /(\d+)–(\d+)/u.exec(row[1])
    const expected = `${String(spec.values.waitMinutes.min)}–${String(spec.values.waitMinutes.max)}`
    if (bound === null) problems.push(`missing the wait bound for profiles.${profile}.waitMinutes`)
    else if (bound[0] !== expected) problems.push(`stale wait bound for profiles.${profile}.waitMinutes: ${bound[0]}, expected ${expected}`)
  }
  const extend = /`minutes` (\d+–\d+)/u.exec(text)
  const extendExpected = `${String(spec.values.extendMinutes.min)}–${String(spec.values.extendMinutes.max)}`
  if (extend === null) problems.push('missing the extend bound for minutes')
  else if (extend[1] !== extendExpected) problems.push(`stale extend bound: ${extend[1]}, expected ${extendExpected}`)
  const listed = /`base` 及其来源（([^）]*)）/u.exec(text)
  if (listed === null) {
    problems.push('missing the apply brief base sources')
  } else {
    const items = listed[1].split(/[、，或]/u).map((item) => item.trim()).filter((item) => item !== '')
    if (items.join('|') !== spec.values.baseSources.join('|')) {
      problems.push(`stale base sources: ${items.join('、')}, expected ${spec.values.baseSources.join('、')}`)
    }
  }
  if (!text.includes(spec.values.validationLine)) problems.push(`missing validation line ${spec.values.validationLine}`)
  for (const field of spec.values.stale) {
    if (!text.includes(`\`${field}\``)) problems.push(`missing stale notice field ${field}`)
  }
  if (!text.includes(`改记到 \`${spec.values.crossChange.field}\``)) {
    problems.push(`missing cross-change refusal field ${spec.values.crossChange.field}`)
  }
  if (text.includes('maxRounds')) problems.push('names the removed round cap maxRounds')
  if (!text.includes(spec.record.root)) problems.push(`missing record root ${spec.record.root}`)
  if (!text.includes('<git common dir>/openspec-flow/review')) problems.push('missing shared record root')
  if (!text.includes('@root-')) problems.push('missing nested-root suffix')
  if (!text.includes('.migrated')) problems.push('missing migration marker')
  if (!text.includes('既不写 `openspec/.gitignore` 也不运行 `git check-ignore`')) problems.push('missing shared-root ignore skip')
  if (!text.includes('旧记录根下的卡片')) problems.push('missing legacy card fallback')
  if (!text.includes('<store>#<change>')) problems.push('missing record key <store>#<change>')
  for (const name of [spec.record.draftFile, spec.record.applyFile, spec.record.waiverFile]) {
    if (!text.includes(name)) problems.push(`missing record file ${name}`)
  }
  if (!text.includes(spec.record.ignore)) problems.push(`missing ignore entry ${spec.record.ignore}`)
  if (!text.includes('openspec/.gitignore')) problems.push('missing the ignored review root file')
  if (!text.includes(spec.record.lockFile)) problems.push(`missing lock file ${spec.record.lockFile}`)
  if (!text.includes(spec.record.lockDirectory)) problems.push(`missing lock directory ${spec.record.lockDirectory}`)
  for (const field of spec.record.lockFields) {
    if (!text.includes(field)) problems.push(`missing lock field ${field}`)
  }
  if (CLI_COMMAND.test(text)) {
    const match = CLI_COMMAND.exec(text)
    problems.push(`names an OpenSpec CLI command: ${String(match?.[0])}`)
  }
  return problems
}

/**
 * Check the README points at the document.
 * @param readme - README text.
 * @returns the problems.
 */
export function checkReadme(readme) {
  return readme.includes('docs/review.md') ? [] : ['README does not link docs/review.md']
}

test('the review document matches the live tools, actions, defaults and record layout', () => {
  const spec = liveCatalog()
  const text = readFileSync(DOC_PATH, 'utf8')
  assert.deepEqual(checkDocument(text, spec), [])
})

test('the review document states the pass criteria and disposition contract', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  for (const phrase of [
    '`passCriteria`',
    '`allowDeferred`',
    '`allowRejected`',
    '门槛内',
    'critical > major > minor > nit',
    '`verified-deferred`',
    '`verified-rejected`',
    '`verifiedDeferred`/`verifiedRejected`',
    '未解决的门槛内 finding 数',
  ]) {
    assert.ok(text.includes(phrase), `the review document states ${phrase}`)
  }
})

test('the README states the optional pass fields and readiness rule', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  for (const phrase of [
    '`passCriteria`',
    '`allowDeferred`',
    '`allowRejected`',
    '门槛内',
    '`verified-deferred`',
    '`verified-rejected`',
    '默认 `major`',
    '所有门槛内 finding 已关闭',
    '`pass` 要求门槛内 finding 已解决',
    '`changes-requested` 要求仍有门槛内未解决项',
  ]) {
    assert.ok(readme.includes(phrase), `the README states ${phrase}`)
  }
})

test('the review document and README state the requirement length limit', () => {
  const values = docValues()
  const text = readFileSync(DOC_PATH, 'utf8')
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  const limit = `${String(values.requirementLengthLimit)} 字符上限`
  assert.ok(text.includes(limit), `the document states ${limit}`)
  assert.ok(readme.includes(limit), `the README states ${limit}`)
  assert.ok(text.includes(values.validationLine), `the document states ${values.validationLine}`)
})

test('the README links the review document', () => {
  assert.deepEqual(checkReadme(readFileSync(join(ROOT, 'README.md'), 'utf8')), [])
})

test('the review document states the shared brief report contract', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  assert.match(text, /同一渲染器按当前轮生成/)
  assert.match(text, /R<round>-NN/)
  assert.match(text, /`verified-fixed`、`verified-deferred`、`verified-rejected`、`still-open`、`regressed`/)
  assert.match(text, /首轮为空/)
  assert.match(text, /本轮开始前已记录/)
})

test('the README states the entry table, pipeline and per-entry records', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  for (const phrase of [
    '`reviews` 的键是入口名',
    '顶层 `pipeline` 的 `beforeApply`',
    '`beforeArchive`',
    '`<entry>-review.json`',
    '`openspec_review` 的 `review` 选择锁定策略中的入口名',
  ]) {
    assert.ok(readme.includes(phrase), `the README names ${phrase}`)
  }
})

test('the review document scopes a reviewer waiver to the round it was approved for', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  const row = text.split('\n').find((line) => line.includes('**reviewer 不可用**'))
  assert.ok(row, 'the document keeps the unavailable-reviewer row')
  assert.match(row, /豁免只覆盖批准时的那一轮与那时的工件哈希/)
  assert.match(row, /仍要求自己的通过结论/)
  assert.match(row, /`waiting` 或 `overdue`/)
  assert.match(row, /再次批准 `waive-reviewer`/)
  assert.match(row, /仍须结论为 `pass`/)
})

test('the review document scopes the readiness waiver to its round', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  const line = text.split('\n').find((entry) => entry.startsWith('就绪度（readiness）要求：'))
  assert.ok(line, 'the document keeps the readiness paragraph')
  assert.match(line, /豁免只跳过被豁免那一轮与那个对象上的“报告”检查/)
  assert.match(line, /该轮仍须通过 verdict 检查/)
  assert.match(line, /之后的轮次或改绑到新对象的同一轮须有自己的通过报告/)
  assert.match(line, /覆盖缺口标记保留/)
  assert.match(line, /没有轮次的旧豁免按覆盖每一轮处理/)
  assert.doesNotMatch(line, /跳过“报告与 verdict”检查/)
})

test('the review document and README state the apply brief base scope', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  assert.match(text, /base tree/)
  assert.match(text, /空 diff/)
  assert.match(text, /封存 commit、显式 `base`、merge-base，或重取后的 `rebase` fork/)
  assert.match(text, /rebasedFrom/)
  assert.match(text, /整棵已提交树才是评审对象/)
  assert.match(text, /可选 `base`/)
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  assert.match(readme, /可选 `base`/)
})

test('the review document and README state the no-draft apply baseline', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  for (const phrase of [
    'baseline',
    '`none`',
    '显式 `baseline: "none"`',
    '已有 draft 记录时拒绝',
    'git check-ignore',
    'openspec/.gitignore',
  ]) {
    assert.ok(text.includes(phrase), `the document names ${phrase}`)
  }
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  assert.match(readme, /baseline/)
  assert.match(readme, /`none`/)
  assert.match(readme, /默认 `draft`/)
  assert.match(readme, /非空 `base`/)
})

test('the review document and README state the requirement length gate', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  for (const phrase of [
    'ADDED',
    'MODIFIED',
    '历史既有超长',
    '不要为了通过长度限制而压缩',
    '专门 change',
    '保留 header 和全部 scenario',
    'openspec_review action=resume review=draft',
    '按 UTF-16 码元',
    '一个 emoji',
  ]) {
    assert.ok(text.includes(phrase), `the document names ${phrase}`)
  }
  assert.doesNotMatch(text, /建议压缩文本|应该压缩文本/)
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  for (const phrase of ['ADDED', 'MODIFIED', '历史超长', 'resume review=draft', '不要为了过闸门压缩文本']) {
    assert.ok(readme.includes(phrase), `the README names ${phrase}`)
  }
})

test('the review document and README state the execution preflight', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  for (const phrase of [
    '执行性预检',
    'requirement 锚点',
    'tasks.md',
    '`test/`',
    '`scripts/`',
    '`execution`',
    'openspec_review action=resume review=draft',
    '另一个尚未归档的 change',
    'openspec_apply_next',
    'apply review',
  ]) {
    assert.ok(text.includes(phrase), `the document names ${phrase}`)
  }
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  for (const phrase of ['执行性预检', 'requirement 锚点', 'tasks.md', '`test/`', '`scripts/`', 'draft `resume`', 'docs/review.md']) {
    assert.ok(readme.includes(phrase), `the README names ${phrase}`)
  }
})

test('the README carries no round-cap policy wording', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  assert.doesNotMatch(readme, /与轮次、等待上限|轮次上限.*策略|maxRounds/)
})

test('the review document explains the apply status states', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  for (const phrase of ['`policy`', '`enabled`', '`available`', '`mode`', '`independent`', 'draft-only']) {
    assert.ok(text.includes(phrase), `the document names ${phrase}`)
  }
  assert.match(text, /评审未开始时按锁定策略该段的 `reviewers` 推导/)
  assert.match(text, /已有评审记录时用记录中的值/)
  assert.match(text, /没有 git 的项目只能用 draft review/)
  assert.match(text, /旧的策略文件可能仍记录/)
  assert.match(text, /无策略或只有 draft 段/)
  assert.match(text, /status 用与 `start`\/`resume` 相同的比较/)
  assert.match(text, /不写记录也不改 `state`/)
  assert.match(text, /每个新的入口轮次/)
  assert.match(text, /唤醒同一个 reviewer/)
  assert.match(text, /不会重复唤醒/)
  assert.doesNotMatch(text, /归档会一直等到 apply review 就绪/)
})

test('the document covers both review kinds and both reviewer modes', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  for (const phrase of ['draft review', 'apply review', 'reviewers 0', 'reviewers 1', 'openspec-reviewer']) {
    assert.ok(text.includes(phrase), `the document names ${phrase}`)
  }
  assert.match(text, /reviewers`?.*`?0/s)
  assert.match(text, /reviewers`?.*`?1/s)
  assert.match(text, /draft brief 的开头在两种模式下相同/)
})

test('the document explains the frozen reviewer', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  for (const phrase of ['已安装副本', '不改变已装副本', '不会触发 HMR 重载', '评审按已装版本完整完成', 'installing-bundles.md']) {
    assert.ok(text.includes(phrase), `the document names ${phrase}`)
  }
  assert.match(text, /重新打包、先在 Plugins 页面移除再安装/)
})

test('a stale tool, default or record path is reported by name', () => {
  const spec = liveCatalog()
  const text = readFileSync(DOC_PATH, 'utf8')

  const removedTool = text.replaceAll('openspec_apply_next', 'openspec_apply_old')
  const toolProblems = checkDocument(removedTool, spec)
  assert.ok(toolProblems.includes('missing tool openspec_apply_next'))
  assert.ok(toolProblems.includes('unknown tool openspec_apply_old'))

  const staleDefault = `${text}\n| \`profiles.standard-directory.maxRounds\` | \`3\` |\n`
  const defaultProblems = checkDocument(staleDefault, spec)
  assert.ok(
    defaultProblems.includes('names the removed round cap maxRounds'),
    defaultProblems.join('; '),
  )

  const renamedKey = text.replace('`profiles.standard-tree.waitMinutes`', '`profiles.standard-tree.wait`')
  const keyProblems = checkDocument(renamedKey, spec)
  assert.ok(keyProblems.includes('missing config key profiles.standard-tree.waitMinutes'))

  const movedRoot = text.replaceAll(`openspec/${REVIEW_DIRECTORY}/`, 'openspec/reviews/')
  const pathProblems = checkDocument(movedRoot, spec)
  assert.ok(pathProblems.includes(`missing record root openspec/${REVIEW_DIRECTORY}/`))

  const cliCommand = `${text}\n\nopenspec validate --all\n`
  const cliProblems = checkDocument(cliCommand, spec)
  assert.ok(cliProblems.some((problem) => problem.startsWith('names an OpenSpec CLI command')))

  const unknownAction = text.replace('"action": "wait"', '"action": "pause"')
  assert.ok(checkDocument(unknownAction, spec).includes('unknown action pause'))

  assert.deepEqual(checkReadme('# README\n'), ['README does not link docs/review.md'])
})

test('a stale number or bound in the document is reported by name', () => {
  const spec = liveCatalog()
  const text = readFileSync(DOC_PATH, 'utf8')
  const limit = spec.values.requirementLengthLimit

  const longer = text.replace(`${String(limit)} 字符上限`, `${String(limit + 1)} 字符上限`)
  const limitProblems = checkDocument(longer, spec)
  assert.ok(
    limitProblems.includes(`stale requirement length limit: ${String(limit + 1)}, expected ${String(limit)}`),
    limitProblems.join('; '),
  )

  const extend = spec.values.extendMinutes
  const wider = text.replace(
    `\`minutes\` ${String(extend.min)}–${String(extend.max)}`,
    `\`minutes\` ${String(extend.min)}–${String(extend.max + 5)}`,
  )
  const extendProblems = checkDocument(wider, spec)
  assert.ok(
    extendProblems.includes(`stale extend bound: ${String(extend.min)}–${String(extend.max + 5)}, expected ${String(extend.min)}–${String(extend.max)}`),
    extendProblems.join('; '),
  )

  const droppedSource = checkDocument(
    text.replace('显式 `base`、merge-base，或重取后的 `rebase` fork', 'merge-base'),
    spec,
  )
  assert.ok(
    droppedSource.some((problem) => problem.startsWith('stale base sources')),
    droppedSource.join('; '),
  )

  const wait = `${String(spec.values.waitMinutes.min)}–${String(spec.values.waitMinutes.max)}`
  const weakWait = checkDocument(text.replaceAll(`，${wait} |`, '，1–240 |'), spec)
  assert.equal(
    weakWait.filter((problem) => problem.startsWith('stale wait bound')).length,
    2,
    weakWait.join('; '),
  )
})

test('the review document states the reviewer catalog and the host strict validation', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  for (const name of ['`read`', '`grep`', '`glob`', '`read_image`', '`web_search`', '`web_fetch`', '`openspec_reviewer`']) {
    assert.ok(text.includes(name), `the document names reviewer tool ${name}`)
  }
  assert.match(text, /实际目录是上述七个工具/)
  assert.match(text, /`read_image` 只在 Host 提供 `attachments` 服务时注册/)
  assert.match(text, /要求该步模型路由声明图片输入/)
  assert.match(text, /Host 继承/)
  assert.match(text, /--strict/)
  assert.match(text, /brief 头部记录/)
  assert.match(text, /reviewer 不再运行校验/)
})

test('the review document explains the seal, the freeze and the plan-change waiver', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  assert.match(text, /封存 commit/)
  assert.match(text, /refs\/openspec-flow\/seal\/<slug>-<hash>/)
  assert.match(text, /封存提交在 land 前不进入 main 的历史/)
  assert.match(text, /私有引用保证 rebase/)
  assert.match(text, /规划副本/)
  assert.match(text, /已跟踪的 `\.gitignore` 修改或删除则恢复到 `HEAD` 版本/)
  assert.match(text, /rebase 后原封存提交与分支上重放的封存提交并存/)
  assert.match(text, /apply 开始后 draft review 冻结/)
  assert.match(text, /scope: "plan-change"/)
  assert.match(text, /plan-change-waiver\.json/)
  assert.match(text, /plan coherence/)
  assert.match(text, /intent fit/)
  assert.match(text, /scope control/)
})

test('the review document explains batch disposition and the removed issue field', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  assert.match(text, /`dispositions` 数组/)
  assert.match(text, /只有一条时仍可用单条 `id` 写法/)
  assert.match(text, /整批先校验后写入，任一条无效时所有 finding 保持不变/)
  assert.match(text, /`deferred` 必须给 note/)
  assert.match(text, /旧记录中的 `issue` 字段保留原样但不读取/)
  assert.match(text, /plan-change 的 `waive` 仍用 `files` 记录豁免，不接受 `dispositions`/)
})

test('the review document states that an abandoned review stays abandoned', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  const row = text.split('\n').find((line) => line.includes('**评审被放弃**'))
  assert.ok(row, 'the document keeps the abandoned-review row')
  assert.match(row, /`abandoned` 是终态/)
  for (const phrase of [
    '`resume`', '`dispose`', '`waive`', '`self-report`', '`retry`', '`replace`', '`waive-reviewer`', '`extend`', '`submit`',
    '新开变更或移除评审记录',
  ]) {
    assert.ok(row.includes(phrase), `the row names ${phrase}`)
  }
})

test('the review document explains the reviewer read targets and the resume gate', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  for (const phrase of ['`own-report`', '`findings`', '`round`', '`resume` 在有 `open` finding 时拒绝开新轮']) {
    assert.ok(text.includes(phrase), `the document names ${phrase}`)
  }
  assert.match(text, /`read` 的 `target` 为 `brief`、`own-report`（可带 `round`）、`findings` 与 `status`/)
  assert.match(text, /`start` 与 `resume` 不接受它/)
  assert.match(text, /`resume` 在有 `open` finding 时拒绝开新轮/)
})

test('the review document explains the non-polling wait and the wakeup', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  assert.match(text, /不轮询/)
  assert.match(text, /waiting.*结束当前轮次/s)
  assert.match(text, /subagents\.sendMessage/)
  assert.match(text, /waitMinutes.*到期/s)
  assert.ok(!text.includes('OPENSPEC_FLOW_REVIEW_POLL_MS'))
})

test('a missing lock layout is reported by name', () => {
  const spec = liveCatalog()
  const text = readFileSync(DOC_PATH, 'utf8')
  const stripped = text.replaceAll('apply.lock.json', 'removed-lock.json')
  const problems = checkDocument(stripped, spec)
  assert.ok(
    problems.some((problem) => problem.startsWith('missing lock file')),
    problems.join('; '),
  )
})

test('the review document explains the cards and the model rule', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  for (const phrase of [
    'cards/<sessionKey>-<kind>-<phase>-<round>[-a<attempt>].json',
    'reviewCards/get',
    'card-delivery.json',
    'conversation.chat.turnTail',
    '起止时间窗口',
    '写入时间升序',
    '投递水位不会越过',
    '默认折叠',
    '点击展开',
    '四档计数',
    '摘要不显示下一步',
    '评审卡不投递',
    'blocked 尝试的 review 卡片文件与标记保留',
    'cards` 标记（sessionId、kind、phase、round、attempt、at）',
    '同一轮、同一尝试',
    '其他入口 → `<entry>-review.json`',
    '缺失 `review` 时按 `draft` 比较',
    '升级前写入的同类卡同样不投递',
    '汇报类型 · change 名 · 评审入口名 · 轮次 · 结论 · 四档计数',
    '入口名缺失时显示 `draft`',
    'change 名缺失时省略',
    '问题、证据、类别、影响、规则、失败路径、建议',
    '`类别`、`规则`、`失败路径` 未记录时不显示',
    '未记录时不显示',
    '合并为一行',
    '不设截断',
    '不分页',
    '固定中文',
    'plan-change waiver',
    'self-report',
    'submit',
    'wait',
    'report',
    'resume',
    'dispose',
    'cards',
    '不进入模型可见面',
    '不依赖 `@deepseek-ai/*`',
  ]) {
    assert.ok(text.includes(phrase), `the document names ${phrase}`)
  }
  assert.match(text, /不复述 findings/)
  assert.match(text, /reviewer 提交后不写评审总结/)
  assert.doesNotMatch(text, /plugin:openspec-flow\/review-card|openspecReviewCards|sessionProjections|probe-session\.mjs|@deepseek-ai\/dsh-session/)
})

test('the review document states the host verification boundary', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  for (const phrase of [
    '自备的隔离干净 DSH',
    '不得安装、重启或修改开发宿主',
    '代理负责准备并运行',
    '自验',
    '不作为代理任务',
    'reviewCards/get',
  ]) {
    assert.ok(text.includes(phrase), `the document states ${phrase}`)
  }
  assert.doesNotMatch(text, /probe-session\.mjs|@deepseek-ai\/dsh-session|sessionProjections/)
})

test('the review document qualifies every dispose example and next action', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  const lines = text.split('\n').filter((line) => line.includes('"action": "dispose"'))
  assert.ok(lines.length >= 2, 'the document keeps both dispose examples')
  for (const line of lines) {
    assert.match(line, /"review": "(draft|apply)"/, line)
  }
  assert.match(text, /openspec_review action=dispose review=<kind>/)
})

test('the review document and README point a blocked finding-free report at resume', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  assert.match(text, /没有可处置的 finding 时，下一步是 `openspec_review action=resume review=<kind>`，不是 `dispose`/)
  assert.match(text, /blocked 报告可能不带 finding/)
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  assert.match(readme, /最新报告为 `blocked` 或 `changes-requested` 且没有 finding 可处置时，下一步是 `openspec_review action=resume review=<kind>`/)
})

test('the review document states that a closed finding cannot be disposed again', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  assert.match(text, /`verified`（验证轮次晚于首次轮次）与 `waived`（带用户批准与豁免文本）是 finding 的终态/)
  assert.match(text, /错误报出 finding 的当前状态并说明它已关闭，不再指向下一步处置/)
  assert.match(text, /仍可再次处置，以便修复这类记录/)
})

test('the README states the review kind and the draft freeze', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  assert.match(readme, /`dispose` 与 finding 的 `waive` 必须显式传 `review`/)
  assert.match(readme, /apply 启动后 draft 记录冻结/)
  assert.match(readme, /openspec_review action=dispose review=<kind>/)
})

test('the review document and README state the card lookup deduplication and batch request', () => {
  const doc = readFileSync(DOC_PATH, 'utf8')
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  for (const phrase of [
    '每个评审根在单次请求内最多扫描一次',
    '按卡片文件绝对路径去重',
    '`turns` 批量请求',
    '`byTurn`',
    '重复 turn 只保留首项',
    '只写一次 `card-delivery.json`',
    '缓存项带 `.git` 的签名',
    '`clearGitRootCache()`',
  ]) {
    assert.ok(doc.includes(phrase), `the document states ${phrase}`)
  }
  for (const phrase of [
    '`turns` 批量请求',
    '`byTurn`',
    '同一张卡只返回一次',
    '[docs/review.md](docs/review.md)',
  ]) {
    assert.ok(readme.includes(phrase), `the README states ${phrase}`)
  }
})

test('the review document names the extra round contract', () => {
  const doc = readFileSync(DOC_PATH, 'utf8')
  for (const text of ['rebaseReview', 'extraRounds', 'roundToken', 'E1']) {
    assert.ok(doc.includes(text), `document names ${text}`)
  }
})

test('the review document states the blocked-attempt refresh and the qualified reuse rule', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  assert.match(text, /对尚无报告且对象未变的轮次再次 `resume` 只会复用该轮/)
  assert.match(text, /原地刷新同一轮/)
  assert.match(text, /round-<n>\/revisions\/<mm>\//)
  assert.match(text, /轮号不变/)
  assert.match(text, /监视是尽力而为/)
  // The notice fields are read from the watch code, so a rename fails here
  // instead of leaving the document stale.
  for (const field of docValues().stale) {
    assert.ok(text.includes(`\`${field}\``), `the document names ${field}`)
  }
})

test('the review document states that a reused round keeps its wait deadline', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  assert.match(text, /复用未报告轮次的 `resume` 不重置该轮的计时起点/)
  assert.match(text, /`wait` 仍按原截止时间返回 `overdue`/)
  assert.match(text, /延长等待只能经用户批准的 `extend`/)
})

test('the review document states the cross-change finding boundary', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  for (const phrase of [
    '另一个 change 的规划工件',
    'openspec/changes/<other>/',
    '不得在轮次无报告期间要求该 change 修改产物',
    '任一结构错误或范围违规都会拒绝整份报告',
    '错误会点名该 finding',
  ]) {
    assert.ok(text.includes(phrase), `the document states ${phrase}`)
  }
  assert.doesNotMatch(text, /任一结构错误都会拒绝整份报告/)
  // The refusal the document describes is the one the implementation raises: it
  // names the finding and points at the report field the document names.
  // The refusal names the field, so the cross-change sentence must carry that
  // same field: matching the field anywhere would also match the report
  // contract's field list.
  const { field } = docValues().crossChange
  assert.ok(text.includes(`改记到 \`${field}\``), `the cross-change sentence names ${field}`)
})

test('the review document states the per-change lifecycle guard', () => {
  const text = readFileSync(DOC_PATH, 'utf8')
  for (const phrase of [
    'lifecycle 锁的进程内顺序守卫按 change 记账',
    '另一个 change 的 archive、land、清理重试与 remove 照常获取',
    '不带 change 的 lifecycle 请求在同仓库仍持有任一 change lock 时被拒绝',
    '释放一把 change lock 只删除它自己的登记',
  ]) {
    assert.ok(text.includes(phrase), `the document states ${phrase}`)
  }
})
