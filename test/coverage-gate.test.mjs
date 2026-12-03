import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  aggregateScope,
  deltaViolations,
  floorViolations,
  newCodeMisses,
  newCodeTotals,
  mergeUntrackedFiles,
  newCodeViolations,
  parseLcov,
  parseArgs as parseGateArgs,
  parseUnifiedDiff,
  percentage,
  resolveBase,
  resolveMode,
  runGate,
  shouldRecordStamp,
  validateBaselineNode,
  writeBaseline,
} from '../scripts/coverage-gate.mjs'
import { parseArgs, runVerification } from '../scripts/coverage.mjs'
import { readStamp as readStampFixture, writeStamp as writeStampFixture } from '../scripts/coverage-stamp.mjs'
import { initFixtureRepo } from './git-fixture.mjs'

const isSource = (file) => file === 'lib/a.js'

function metrics(lineHits = 90, branchHits = 85, functionHits = 95) {
  return {
    line: { hits: lineHits, total: 100 },
    branch: { hits: branchHits, total: 100 },
    function: { hits: functionHits, total: 100 },
  }
}

function lcovText() {
  return [
    'SF:lib/a.js',
    'FN:1,execute',
    'FN:5,execute',
    'FNDA:1,execute',
    'FNDA:0,execute',
    'DA:1,1',
    'DA:2,1',
    'DA:3,0',
    'BRDA:1,0,0,1',
    'BRDA:2,0,1,0',
    'BRDA:2,0,2,-',
    'FNF:2',
    'FNH:1',
    'end_of_record',
  ].join('\n')
}

test('parses lcov without collapsing duplicate function names', () => {
  const files = parseLcov(lcovText())
  const record = files.get('lib/a.js')
  assert.equal(record.lines.size, 3)
  assert.equal(record.branches.length, 3)
  assert.equal(record.functions.length, 2)
  assert.deepEqual(record.functions.map((entry) => entry.hit), [1, 0])
})

test('aggregates line, branch, and function totals', () => {
  const totals = aggregateScope(parseLcov(lcovText()), isSource)
  assert.deepEqual(totals, {
    line: { hits: 2, total: 3 },
    branch: { hits: 1, total: 3 },
    function: { hits: 1, total: 2 },
  })
})

test('computes new-code totals for a line set and a fully new file', () => {
  const files = parseLcov(lcovText())
  const partial = newCodeTotals(files, new Map([['lib/a.js', new Set([2, 3])]]), isSource)
  assert.deepEqual(partial, {
    line: { hits: 1, total: 2 },
    branch: { hits: 0, total: 2 },
    function: { hits: 0, total: 0 },
  })
  const whole = newCodeTotals(files, new Map([['lib/a.js', null]]), isSource)
  assert.deepEqual(whole, {
    line: { hits: 2, total: 3 },
    branch: { hits: 1, total: 3 },
    function: { hits: 1, total: 2 },
  })
})

test('parses added lines from unified zero-context hunks', () => {
  const diff = [
    'diff --git a/lib/a.js b/lib/a.js',
    '--- a/lib/a.js',
    '+++ b/lib/a.js',
    '@@ -1,0 +2,2 @@',
    '+one',
    '+two',
    '@@ -5,1 +7,0 @@',
    '-old',
    '@@ -9,1 +9,1 @@',
    '-before',
    '+after',
    'diff --git a/lib/new.js b/lib/new.js',
    '--- /dev/null',
    '+++ b/lib/new.js',
    '@@ -0,0 +1,2 @@',
    '+first',
    '+second',
    '',
  ].join('\n')
  const added = parseUnifiedDiff(diff)
  assert.deepEqual([...added.get('lib/a.js')], [2, 3, 9])
  assert.deepEqual([...added.get('lib/new.js')], [1, 2])
})

test('maps a rename to its new path', () => {
  const diff = [
    'diff --git a/lib/old.js b/lib/new.js',
    'similarity index 80%',
    'rename from lib/old.js',
    'rename to lib/new.js',
    '--- a/lib/old.js',
    '+++ b/lib/new.js',
    '@@ -1,1 +1,2 @@',
    '-old',
    '+new',
    '+extra',
    '',
  ].join('\n')
  assert.deepEqual([...parseUnifiedDiff(diff).get('lib/new.js')], [1, 2])
})

test('keeps added lines that look like a file header', () => {
  const diff = [
    'diff --git a/lib/a.js b/lib/a.js',
    '--- a/lib/a.js',
    '+++ b/lib/a.js',
    '@@ -1,0 +2,4 @@',
    '+one',
    '+++ two',
    '+ ++ three',
    '+four',
    '@@ -20,0 +30,1 @@',
    '+five',
    '',
  ].join('\n')
  const added = parseUnifiedDiff(diff)
  assert.equal(added.size, 1)
  assert.deepEqual([...added.get('lib/a.js')], [2, 3, 4, 5, 30])
})

test('starts a new file only at a diff header', () => {
  const diff = [
    'diff --git a/lib/a.js b/lib/a.js',
    '--- a/lib/a.js',
    '+++ b/lib/a.js',
    '@@ -1,0 +2,2 @@',
    '+alpha',
    '+++ not-a-header',
    'diff --git a/lib/b.js b/lib/b.js',
    '--- a/lib/b.js',
    '+++ b/lib/b.js',
    '@@ -1,0 +1,2 @@',
    '+beta',
    '+gamma',
    '',
  ].join('\n')
  const added = parseUnifiedDiff(diff)
  assert.deepEqual([...added.keys()], ['lib/a.js', 'lib/b.js'])
  assert.deepEqual([...added.get('lib/a.js')], [2, 3])
  assert.deepEqual([...added.get('lib/b.js')], [1, 2])
})

test('rejects a diff without a file header', () => {
  assert.throws(
    () => parseUnifiedDiff(['+++ b/lib/a.js', '@@ -1,0 +1,1 @@', '+alpha', ''].join('\n')),
    /no file header/,
  )
  assert.equal(parseUnifiedDiff('').size, 0)
})

test('a hunk line disarms a pending file header', () => {
  const diff = [
    'diff --git a/lib/a.js b/lib/a.js',
    '@@ -1,0 +2,1 @@',
    '+alpha',
    '+++ b/lib/phantom.js',
    '',
  ].join('\n')
  assert.equal(parseUnifiedDiff(diff).size, 0)
})

test('marks untracked source files as fully new and skips other files', () => {
  const added = new Map()
  mergeUntrackedFiles(added, ['lib/new.js', 'test/new.test.mjs', 'README.md'], (file) => file.startsWith('lib/'))
  assert.equal(added.get('lib/new.js'), null)
  assert.equal(added.has('test/new.test.mjs'), false)
  assert.equal(added.has('README.md'), false)
})

test('lists uncovered new-code locations', () => {
  const files = parseLcov(lcovText())
  const misses = newCodeMisses(files, new Map([['lib/a.js', new Set([2, 3])]]), isSource)
  assert.deepEqual(misses.sort(), [
    'lib/a.js:2 branch',
    'lib/a.js:2 branch',
    'lib/a.js:3 line',
  ])
})

test('checks exact floor boundaries', () => {
  assert.deepEqual(floorViolations('plugin', metrics(90, 85, 95), { line: 90, branch: 85, function: 95 }), [])
  const violations = floorViolations('plugin', metrics(89, 84, 94), { line: 90, branch: 85, function: 95 })
  assert.equal(violations.length, 3)
  assert.match(violations[0], /plugin line 89\.00% < 90\.00%/)
})

test('requires every new function to be called', () => {
  assert.deepEqual(
    newCodeViolations('plugin', metrics(100, 100, 100), { line: 95, branch: 90, function: 100 }),
    [],
  )
  const violations = newCodeViolations('plugin', metrics(100, 100, 99), { line: 95, branch: 90, function: 100 })
  assert.equal(violations.length, 1)
  assert.match(violations[0], /new-code function 99\.00% < 100\.00%/)
})

test('allows an exact one-point delta and rejects a larger drop', () => {
  const baseline = metrics(90, 85, 95)
  assert.deepEqual(deltaViolations('plugin', metrics(89, 85, 95), baseline, 1), [])
  assert.equal(deltaViolations('plugin', metrics(88, 85, 95), baseline, 1).length, 1)
  assert.equal(
    deltaViolations(
      'plugin',
      { line: { hits: 889, total: 1000 }, branch: { hits: 85, total: 100 }, function: { hits: 95, total: 100 } },
      { line: { hits: 900, total: 1000 }, branch: { hits: 85, total: 100 }, function: { hits: 95, total: 100 } },
      1,
    ).length,
    1,
  )
})

test('computes percentages and null for an empty metric', () => {
  assert.equal(percentage({ hits: 1, total: 2 }), 50)
  assert.equal(percentage({ hits: 0, total: 0 }), null)
})

test('validates the baseline Node major and range', () => {
  const requirements = { primaryMajor: 24, range: '>=24.9.0' }
  assert.doesNotThrow(() => validateBaselineNode({ node: { version: 'v24.22.2', range: '>=24.9.0' } }, requirements))
  assert.doesNotThrow(() => validateBaselineNode({ node: { version: 'v24.9.0', range: '>=24.9.0' } }, requirements))
  assert.throws(
    () => validateBaselineNode({ node: { version: 'v26.12.0', range: '>=24.9.0' } }, requirements),
    /primary major 24/,
  )
  assert.throws(
    () => validateBaselineNode({ node: { version: 'v24.8.9', range: '>=24.9.0' } }, requirements),
    /does not satisfy engines\.node/,
  )
  assert.throws(() => validateBaselineNode({}, requirements), /node\.version/)
})

test('ratchets the baseline and requires an explicit lower override', () => {
  const root = mkdtempSync(join(tmpdir(), 'coverage-gate-'))
  try {
    const requirements = { primaryMajor: 24, range: '>=24.9.0' }
    writeFileSync(
      join(root, 'coverage.baseline.json'),
      JSON.stringify({
        version: 1,
        node: { version: 'v24.22.2', range: '>=24.9.0' },
        scopes: { plugin: metrics(90) },
      }),
    )
    assert.throws(
      () => writeBaseline(root, { plugin: metrics(80) }, requirements, { allowLower: false, reason: null }),
      /would drop/,
    )
    const raised = writeBaseline(root, { plugin: metrics(95) }, requirements, { allowLower: false, reason: null })
    assert.equal(raised.scopes.plugin.line.hits, 95)
    const lowered = writeBaseline(
      root,
      { plugin: metrics(80) },
      requirements,
      { allowLower: true, reason: 'removed covered code' },
    )
    assert.equal(lowered.reason, 'removed covered code')
    assert.equal(JSON.parse(readFileSync(join(root, 'coverage.baseline.json'), 'utf8')).scopes.plugin.line.hits, 80)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  return result
}

function lcov(source, lines, branches = [], functions = []) {
  const records = [`SF:${source}`]
  for (const [line, count] of lines) records.push(`DA:${line},${count}`)
  for (const [line, block, branch, taken] of branches) records.push(`BRDA:${line},${block},${branch},${taken}`)
  for (const [name, line, hit] of functions) {
    records.push(`FN:${line},${name}`)
    records.push(`FNDA:${hit},${name}`)
  }
  records.push('end_of_record')
  return `${records.join('\n')}\n`
}

test('rejects an instrumented run with no lcov', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coverage-empty-'))
  try {
    writeJson(join(root, 'coverage.config.json'), {
      primaryNodeMajor: 24,
      mode: 'report',
      thresholds: {
        absolute: { line: 90, branch: 85, function: 95 },
        deltaMaxDrop: 1,
        newCode: { line: 95, branch: 90, function: 100 },
      },
    })
    writeJson(join(root, 'package.json'), { engines: { node: '>=24.9.0' } })
    await assert.rejects(runGate({ root }), /missing lcov for plugin/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('report mode exits zero and enforce mode exits one for the same run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coverage-modes-'))
  try {
    initFixtureRepo(root, ['-b', 'main'])
    git(root, ['config', 'user.email', 'test@example.com'])
    git(root, ['config', 'user.name', 'Test'])
    mkdirSync(join(root, 'lib'), { recursive: true })
    writeFileSync(join(root, 'index.js'), 'export const a = 1\n')
    writeFileSync(join(root, 'lib', 'a.js'), 'export const b = 2\n')
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ engines: { node: '>=24.9.0' } }, null, 2),
    )
    writeFileSync(
      join(root, 'coverage.config.json'),
      JSON.stringify({
        primaryNodeMajor: 24,
        mode: 'report',
        thresholds: {
          absolute: { line: 90, branch: 85, function: 95 },
          deltaMaxDrop: 1,
          newCode: { line: 95, branch: 90, function: 100 },
        },
      }, null, 2),
    )
    writeJson(join(root, 'coverage.baseline.json'), {
      version: 1,
      node: { version: process.version, range: '>=24.9.0' },
      scopes: {
        plugin: {
          line: { hits: 0, total: 0 },
          branch: { hits: 0, total: 0 },
          function: { hits: 0, total: 0 },
        },
      },
    })
    mkdirSync(join(root, '.coverage'), { recursive: true })
    writeFileSync(
      join(root, '.coverage', 'plugin.info'),
      lcov('index.js', [[1, 1]], [[1, 0, 0, 1]], [['a', 1, 1]]) +
        lcov('lib/a.js', [[1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 0], [7, 0], [8, 0], [9, 0], [10, 0]], [], []),
    )
    git(root, ['add', '-A'])
    git(root, ['commit', '-m', 'base'])

    assert.equal(await runGate({ root, mode: 'report', base: 'main' }), 0)
    assert.equal(await runGate({ root, mode: 'enforce', base: 'main' }), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function makePassingGateRepo() {
  const root = mkdtempSync(join(tmpdir(), 'coverage-pass-'))
  initFixtureRepo(root, ['-b', 'main'])
  git(root, ['config', 'user.email', 'test@example.com'])
  git(root, ['config', 'user.name', 'Test'])
  writeFileSync(join(root, 'index.js'), 'export const a = 1\n')
  writeFileSync(join(root, 'client.js'), 'export const client = 1\n')
  writeFileSync(join(root, 'reviewer.js'), 'export const reviewer = 1\n')
  writeFileSync(join(root, '.gitignore'), '.cache/\n')
  writeFileSync(join(root, 'package-lock.json'), '{"lockfileVersion":3}\n')
  mkdirSync(join(root, 'lib'), { recursive: true })
  writeFileSync(join(root, 'lib', 'a.js'), 'export const b = 2\n')
  mkdirSync(join(root, 'test'), { recursive: true })
  writeFileSync(join(root, 'test', 'fixture.test.mjs'), "import test from 'node:test'\n")
  mkdirSync(join(root, 'scripts'), { recursive: true })
  for (const name of ['coverage.mjs', 'coverage-gate.mjs', 'coverage-stamp.mjs', 'coverage-run-retry.mjs', 'run-tests.mjs', 'test-env.mjs', 'node-version.mjs', 'check-pre-push.mjs']) {
    writeFileSync(join(root, 'scripts', name), '// fixture\n')
  }
  writeJson(join(root, 'package.json'), { engines: { node: '>=24.9.0' } })
  writeJson(join(root, 'coverage.config.json'), {
    primaryNodeMajor: 24,
    mode: 'enforce',
    thresholds: {
      absolute: { line: 90, branch: 85, function: 95 },
      deltaMaxDrop: 1,
      newCode: { line: 95, branch: 90, function: 100 },
    },
  })
  writeJson(join(root, 'coverage.baseline.json'), {
    version: 1,
    node: { version: process.version, range: '>=24.9.0' },
    scopes: {
      plugin: {
        line: { hits: 0, total: 0 },
        branch: { hits: 0, total: 0 },
        function: { hits: 0, total: 0 },
      },
    },
  })
  mkdirSync(join(root, '.coverage'), { recursive: true })
  writeFileSync(
    join(root, '.coverage', 'plugin.info'),
    lcov('index.js', [[1, 1]], [[1, 0, 0, 1]], [['a', 1, 1]]) + lcov('lib/a.js', [[1, 1]], [[1, 0, 0, 1]], [['b', 1, 1]]),
  )
  git(root, ['add', '-A'])
  git(root, ['commit', '-m', 'passing'])
  return root
}

test('the stamp predicate is true only for a clean enforce pass', () => {
  const base = { mode: 'enforce', updateBaseline: false, code: 0, violations: [] }
  assert.equal(shouldRecordStamp(base), true)
  assert.equal(shouldRecordStamp({ ...base, mode: 'report' }), false)
  assert.equal(shouldRecordStamp({ ...base, updateBaseline: true }), false)
  assert.equal(shouldRecordStamp({ ...base, code: 1 }), false)
  assert.equal(shouldRecordStamp({ ...base, violations: ['plugin line 89% < 90%'] }), false)
})

test('resolveMode prefers the request, falls back to the config and rejects an unknown mode', () => {
  const root = mkdtempSync(join(tmpdir(), 'coverage-mode-'))
  try {
    writeJson(join(root, 'coverage.config.json'), { mode: 'report' })
    writeJson(join(root, 'package.json'), { engines: { node: '>=24.9.0' } })
    assert.equal(resolveMode(root, 'enforce'), 'enforce')
    assert.equal(resolveMode(root, undefined), 'report')
    assert.throws(() => resolveMode(root, 'audit'), /unknown coverage mode/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a passing enforce run reports the resolved base to onEnforcePass', async () => {
  const root = makePassingGateRepo()
  try {
    const head = git(root, ['rev-parse', 'HEAD']).stdout.trim()
    const passed = []
    const failed = []
    const code = await runGate({
      root,
      mode: 'enforce',
      base: 'main',
      onEnforcePass: (payload) => passed.push(payload),
      onEnforceFail: (payload) => failed.push(payload),
    })
    assert.equal(code, 0)
    assert.equal(passed.length, 1)
    assert.equal(passed[0].base, head)
    assert.equal(failed.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the default base is the remote-tracking ref, not a branch of that name', async () => {
  assert.equal(parseArgs([]).base, 'refs/remotes/origin/main')
  assert.equal(parseGateArgs([]).base, 'refs/remotes/origin/main')
  const root = makePassingGateRepo()
  try {
    const first = git(root, ['rev-parse', 'HEAD']).stdout.trim()
    mkdirSync(join(root, 'docs'), { recursive: true })
    writeFileSync(join(root, 'docs', 'note.md'), 'note\n')
    git(root, ['add', '-A'])
    git(root, ['commit', '-m', 'second'])
    const head = git(root, ['rev-parse', 'HEAD']).stdout.trim()
    // A bare `origin/main` resolves to a local branch of that name first, so
    // the two refs must name different commits for this run to tell the
    // default apart.
    git(root, ['branch', 'origin/main', head])
    git(root, ['update-ref', 'refs/remotes/origin/main', first])
    const passed = []
    const code = await runGate({ root, mode: 'enforce', onEnforcePass: (payload) => passed.push(payload) })
    assert.equal(code, 0)
    assert.equal(passed.length, 1)
    assert.equal(passed[0].base, first)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a violating enforce run reports to onEnforceFail and not onEnforcePass', async () => {
  const root = makePassingGateRepo()
  try {
    writeFileSync(join(root, 'lib', 'a.js'), 'export const b = 2\nexport const c = 3\n')
    mkdirSync(join(root, '.coverage'), { recursive: true })
    writeFileSync(
      join(root, '.coverage', 'plugin.info'),
      lcov('index.js', [[1, 1]], [[1, 0, 0, 1]], [['a', 1, 1]]) + lcov('lib/a.js', [[1, 1], [2, 0]], [], []),
    )
    git(root, ['add', '-A'])
    git(root, ['commit', '-m', 'violating'])
    const passed = []
    const failed = []
    const code = await runGate({
      root,
      mode: 'enforce',
      base: 'main',
      onEnforcePass: (payload) => passed.push(payload),
      onEnforceFail: (payload) => failed.push(payload),
    })
    assert.equal(code, 1)
    assert.equal(passed.length, 0)
    assert.equal(failed.length, 1)
    assert.ok(failed[0].violations.length > 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an update-baseline run returns zero and fires neither callback', async () => {
  const root = makePassingGateRepo()
  try {
    writeFileSync(join(root, 'lib', 'a.js'), 'export const b = 2\nexport const c = 3\n')
    writeFileSync(
      join(root, '.coverage', 'plugin.info'),
      lcov('index.js', [[1, 1]], [[1, 0, 0, 1]], [['a', 1, 1]]) + lcov('lib/a.js', [[1, 1], [2, 0]], [], []),
    )
    git(root, ['add', '-A'])
    git(root, ['commit', '-m', 'violating'])
    const passed = []
    const failed = []
    const code = await runGate({
      root,
      mode: 'enforce',
      base: 'main',
      updateBaseline: true,
      onEnforcePass: (payload) => passed.push(payload),
      onEnforceFail: (payload) => failed.push(payload),
    })
    assert.equal(code, 0)
    assert.equal(passed.length, 0)
    assert.equal(failed.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a preflight or argument failure leaves the recorded stamp untouched', async () => {
  const root = makePassingGateRepo()
  try {
    writeJson(join(root, '.gitignore'), '.cache/\n')
    writeFileSync(join(root, 'test-placeholder'), '')
    git(root, ['add', '-A'])
    git(root, ['commit', '-m', 'add ignore'])
    const base = resolveBase(root, 'main')
    writeStampFixture({ root, base })
    assert.ok(readStampFixture(root) !== null)
    await assert.rejects(runVerification({ root, argv: ['--bogus'] }), /unknown argument/)
    assert.ok(readStampFixture(root) !== null, 'an argument failure must not clear the stamp')
    await assert.rejects(runVerification({ root, argv: [], version: 'v22.0.0' }), /requires Node 24/)
    assert.ok(readStampFixture(root) !== null, 'a preflight failure must not clear the stamp')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('report mode does not pass without a usable baseline', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coverage-report-baseline-'))
  try {
    initFixtureRepo(root, ['-b', 'main'])
    git(root, ['config', 'user.email', 'test@example.com'])
    git(root, ['config', 'user.name', 'Test'])
    mkdirSync(join(root, 'lib'), { recursive: true })
    writeFileSync(join(root, 'index.js'), 'export const a = 1\n')
    writeFileSync(join(root, 'lib', 'a.js'), 'export const b = 2\n')
    writeFileSync(join(root, 'package.json'), JSON.stringify({ engines: { node: '>=24.9.0' } }, null, 2))
    writeFileSync(join(root, 'coverage.config.json'), JSON.stringify({
      primaryNodeMajor: 24,
      mode: 'report',
      thresholds: {
        absolute: { line: 90, branch: 85, function: 95 },
        deltaMaxDrop: 1,
        newCode: { line: 95, branch: 90, function: 100 },
      },
    }, null, 2))
    mkdirSync(join(root, '.coverage'), { recursive: true })
    writeFileSync(join(root, '.coverage', 'plugin.info'), lcov('index.js', [[1, 1]], [[1, 0, 0, 1]], [['a', 1, 1]]))
    git(root, ['add', '-A'])
    git(root, ['commit', '-m', 'base'])

    await assert.rejects(runGate({ root, mode: 'report', base: 'main' }), /coverage\.baseline\.json is missing/u, 'a missing baseline fails the report mode')

    writeJson(join(root, 'coverage.baseline.json'), {
      version: 1,
      node: { version: 'v26.0.0', range: '>=24.9.0' },
      scopes: {},
    })
    await assert.rejects(
      runGate({ root, mode: 'report', base: 'main' }),
      /does not match primary major 24/u,
      'an unusable baseline fails the report mode',
    )

    // An unparsable baseline is not a tolerated failure: it aborts both modes,
    // including the run that would rewrite it.
    writeFileSync(join(root, 'coverage.baseline.json'), '{ not json')
    await assert.rejects(runGate({ root, mode: 'report', base: 'main' }), SyntaxError, 'an unparsable baseline aborts the report mode')
    await assert.rejects(runGate({ root, mode: 'enforce', base: 'main' }), SyntaxError, 'an unparsable baseline aborts the enforce mode')
    await assert.rejects(
      runGate({ root, mode: 'report', base: 'main', updateBaseline: true }),
      SyntaxError,
      'an unparsable baseline aborts the run that updates it',
    )

    // Updating the baseline is the one path that tolerates both failures.
    rmSync(join(root, 'coverage.baseline.json'))
    assert.equal(await runGate({ root, mode: 'report', base: 'main', updateBaseline: true }), 0)
    assert.equal(existsSync(join(root, 'coverage.baseline.json')), true, 'the missing baseline is regenerated')
    writeJson(join(root, 'coverage.baseline.json'), {
      version: 1,
      node: { version: 'v26.0.0', range: '>=24.9.0' },
      scopes: {},
    })
    assert.equal(await runGate({ root, mode: 'report', base: 'main', updateBaseline: true }), 0)
    const rewritten = JSON.parse(readFileSync(join(root, 'coverage.baseline.json'), 'utf8'))
    assert.equal(rewritten.node.version, process.version, 'the unusable baseline is rewritten')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

/** The lcov record a passing fixture run writes. */
function passingLcov() {
  return (
    lcov('index.js', [[1, 1]], [[1, 0, 0, 1]], [['a', 1, 1]]) +
    lcov('lib/a.js', [[1, 1]], [[1, 0, 0, 1]], [['b', 1, 1]])
  )
}

/** The lcov record a fixture run writes below the line floor. */
function violatingLcov() {
  return lcov('index.js', [[1, 1]], [[1, 0, 0, 1]], [['a', 1, 1]]) + lcov('lib/a.js', [[1, 0]], [], [])
}

/**
 * Turn a passing gate repository into one the entrypoint can run end to end.
 *
 * The committed `scripts/run-tests.mjs` stub reads `.cache/run-mode.json`, which
 * is ignored, so a test can switch the run's outcome without dirtying the tree
 * the stamp requires to be clean. `.coverage/` is ignored as well: the
 * entrypoint recreates it and the gate writes its report there before the
 * stamp decision.
 *
 * @returns the repository root.
 */
function entrypointRoot() {
  const root = makePassingGateRepo()
  writeFileSync(join(root, '.gitignore'), '.cache/\n.coverage/\n')
  writeFileSync(
    join(root, 'scripts', 'run-tests.mjs'),
    [
      "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'",
      "let mode = 'pass'",
      'try {',
      "  mode = JSON.parse(readFileSync('.cache/run-mode.json', 'utf8')).mode",
      '} catch {}',
      "let attempt = 0",
      'try {',
      "  attempt = Number(readFileSync('.cache/attempts', 'utf8'))",
      '} catch {}',
      'attempt += 1',
      "mkdirSync('.cache', { recursive: true })",
      "writeFileSync('.cache/attempts', String(attempt))",
      "const emptyCoverageWarning = '\u2139 Warning: Could not report code coverage. Error [ERR_OPERATION_FAILED]: Operation failed: coverage file is empty: /tmp/run/node-coverage-X/coverage-999-1-0.json\\n'",
      "const allTestsPassed = '\u2139 tests 1\\n\u2139 pass 1\\n\u2139 fail 0\\n'",
      'const emptyCoverageFile = () => {',
      '  const directory = process.env.NODE_V8_COVERAGE',
      '  if (!directory) return',
      '  mkdirSync(directory, { recursive: true })',
      "  writeFileSync(directory + '/coverage-999-1-0.json', '')",
      '}',
      "if (mode === 'coverage-report-failure-once' && attempt === 1) {",
      '  emptyCoverageFile()',
      '  process.stdout.write(emptyCoverageWarning)',
      '  process.stdout.write(allTestsPassed)',
      '  process.exit(1)',
      '}',
      "if (mode === 'coverage-report-failure-always') {",
      '  emptyCoverageFile()',
      '  process.stdout.write(emptyCoverageWarning)',
      '  process.stdout.write(allTestsPassed)',
      '  process.exit(1)',
      '}',
      "if (mode === 'empty-coverage-evidence') {",
      '  emptyCoverageFile()',
      "  process.stdout.write('\u2716 a test failed\\n\u2139 tests 1\\n\u2139 pass 0\\n\u2139 fail 1\\n')",
      '  process.exit(1)',
      '}',
      "if (mode === 'test-failure') {",
      "  process.stdout.write('\u2716 a test failed\\n\u2139 tests 1\\n\u2139 pass 0\\n\u2139 fail 1\\n')",
      '  process.exit(1)',
      '}',
      "if (mode === 'fail') process.exit(1)",
      "mkdirSync('.coverage', { recursive: true })",
      `if (mode !== 'no-lcov') writeFileSync('.coverage/plugin.info', mode === 'violate' ? ${JSON.stringify(violatingLcov())} : ${JSON.stringify(passingLcov())})`,
      '',
    ].join('\n'),
  )
  // The first commit tracked `.coverage/plugin.info`; drop it from the index so
  // deleting and recreating the directory cannot dirty the tree.
  git(root, ['rm', '--cached', '-r', '.coverage'])
  git(root, ['add', '-A'])
  git(root, ['commit', '-m', 'add the run stub'])
  return root
}

/**
 * @param root - repository root.
 * @param mode - the stub's outcome: `pass`, `fail`, `violate`, `no-lcov`,
 *   `coverage-report-failure-once`, `coverage-report-failure-always` or
 *   `test-failure`, `empty-coverage-evidence`. `violate` writes a
 *   gate-violating lcov, `no-lcov` leaves it missing, `fail` makes the suite
 *   exit non-zero, the two coverage-report modes exit non-zero after every test
 *   passed, `test-failure` reports a failing test, and
 *   `empty-coverage-evidence` reports a failing test together with a zero-byte
 *   coverage file.
 */
function writeRun(root, mode) {
  mkdirSync(join(root, '.cache'), { recursive: true })
  writeJson(join(root, '.cache', 'run-mode.json'), { mode })
}

/**
 * Capture everything written to stderr while the callback runs.
 *
 * @param run - an async callback.
 * @returns the callback's value and the captured text.
 */
async function captureStderr(run) {
  const chunks = []
  const original = process.stderr.write
  process.stderr.write = (chunk) => {
    chunks.push(String(chunk))
    return true
  }
  try {
    return { result: await run(), stderr: chunks.join('') }
  } finally {
    process.stderr.write = original
  }
}

test('a passing enforce run writes the stamp through the entrypoint', async () => {
  const root = entrypointRoot()
  try {
    writeRun(root, 'pass')
    const head = git(root, ['rev-parse', 'HEAD']).stdout.trim()
    assert.equal(await runVerification({ root, argv: [] }), 0)
    const record = readStampFixture(root)
    assert.ok(record !== null, 'a passing enforce run must record a stamp')
    assert.equal(record.head, head)
    assert.equal(record.base, resolveBase(root, 'origin/main'))
    assert.equal(git(root, ['status', '--porcelain']).stdout.trim(), '')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a suite failure clears the stamp through the entrypoint', async () => {
  const root = entrypointRoot()
  try {
    writeStampFixture({ root, base: resolveBase(root, 'origin/main') })
    assert.ok(readStampFixture(root) !== null)
    writeRun(root, 'fail')
    assert.equal(await runVerification({ root, argv: [] }), 1)
    assert.equal(readStampFixture(root), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a gate violation clears the stamp through the entrypoint', async () => {
  const root = entrypointRoot()
  try {
    writeStampFixture({ root, base: resolveBase(root, 'origin/main') })
    assert.ok(readStampFixture(root) !== null)
    writeRun(root, 'violate')
    assert.equal(await runVerification({ root, argv: [] }), 1)
    assert.equal(readStampFixture(root), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a gate error clears the stamp through the entrypoint', async () => {
  const root = entrypointRoot()
  try {
    writeStampFixture({ root, base: resolveBase(root, 'origin/main') })
    assert.ok(readStampFixture(root) !== null)
    writeRun(root, 'no-lcov')
    await assert.rejects(runVerification({ root, argv: [] }), /missing lcov for plugin/)
    assert.equal(readStampFixture(root), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a report run writes no stamp and keeps an existing one on failure', async () => {
  const root = entrypointRoot()
  try {
    writeRun(root, 'pass')
    assert.equal(await runVerification({ root, argv: ['--report-only'] }), 0)
    assert.equal(readStampFixture(root), null, 'a report run must not write the stamp')
    writeStampFixture({ root, base: resolveBase(root, 'origin/main') })
    writeRun(root, 'fail')
    assert.equal(await runVerification({ root, argv: ['--report-only'] }), 1)
    assert.ok(readStampFixture(root) !== null, 'a report run must not clear the stamp')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an in-scope file without an lcov record is a missing-coverage violation', async () => {
  const root = makePassingGateRepo()
  try {
    writeFileSync(join(root, 'lib', 'b.js'), 'export const d = 4\n')
    git(root, ['add', '-A'])
    git(root, ['commit', '-m', 'add an uncovered file'])
    assert.equal(await runGate({ root, mode: 'enforce', base: 'main' }), 1)
    const report = readFileSync(join(root, '.coverage', 'report.md'), 'utf8')
    assert.match(report, /missing coverage record: plugin: lib\/b\.js/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a baseline range that differs from the current range is rendered and warned about', async () => {
  const root = makePassingGateRepo()
  try {
    const baseline = JSON.parse(readFileSync(join(root, 'coverage.baseline.json'), 'utf8'))
    baseline.node.range = '>=24.5.0'
    writeJson(join(root, 'coverage.baseline.json'), baseline)
    git(root, ['add', '-A'])
    git(root, ['commit', '-m', 'record an older range'])
    assert.equal(await runGate({ root, mode: 'enforce', base: 'main' }), 0)
    const report = readFileSync(join(root, '.coverage', 'report.md'), 'utf8')
    assert.match(report, /- baseline range: >=24\.5\.0/)
    assert.match(report, /- baseline range >=24\.5\.0 differs from current >=24\.9\.0/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a coverage-report failure is repeated once and the pass writes the stamp', async () => {
  const root = entrypointRoot()
  try {
    writeRun(root, 'coverage-report-failure-once')
    const head = git(root, ['rev-parse', 'HEAD']).stdout.trim()
    assert.equal(await runVerification({ root, argv: [] }), 0)
    assert.equal(readFileSync(join(root, '.cache', 'attempts'), 'utf8'), '2')
    const record = readStampFixture(root)
    assert.ok(record !== null, 'the repeated pass writes the stamp')
    assert.equal(record.head, head)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a second coverage-report failure is reported and clears the stamp', async () => {
  const root = entrypointRoot()
  try {
    writeStampFixture({ root, base: resolveBase(root, 'origin/main') })
    writeRun(root, 'coverage-report-failure-always')
    assert.equal(await runVerification({ root, argv: [] }), 1)
    assert.equal(readFileSync(join(root, '.cache', 'attempts'), 'utf8'), '2')
    assert.equal(readStampFixture(root), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a failing test is not repeated', async () => {
  const root = entrypointRoot()
  try {
    writeRun(root, 'test-failure')
    assert.equal(await runVerification({ root, argv: [] }), 1)
    assert.equal(readFileSync(join(root, '.cache', 'attempts'), 'utf8'), '1')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an empty coverage file keeps the attempt directory', async () => {
  const root = entrypointRoot()
  try {
    writeRun(root, 'empty-coverage-evidence')
    const { result, stderr } = await captureStderr(() => runVerification({ root, argv: [] }))
    assert.equal(result, 1)
    const directory = join(root, '.coverage', 'v8-1')
    assert.equal(existsSync(join(directory, 'coverage-999-1-0.json')), true, 'the zero-byte coverage file is kept')
    assert.ok(stderr.includes(`kept the V8 coverage files of attempt 1 at ${directory}`), 'the kept directory is printed')
    assert.ok(stderr.includes('empty coverage files: coverage-999-1-0.json'), 'the empty file is named')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a run without an empty coverage file removes the attempt directory', async () => {
  const root = entrypointRoot()
  try {
    writeRun(root, 'pass')
    assert.equal(await runVerification({ root, argv: [] }), 0)
    assert.equal(existsSync(join(root, '.coverage', 'v8-1')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the first attempt evidence survives the repeated attempt', async () => {
  const root = entrypointRoot()
  try {
    writeRun(root, 'coverage-report-failure-once')
    assert.equal(await runVerification({ root, argv: [] }), 0)
    assert.equal(existsSync(join(root, '.coverage', 'v8-1', 'coverage-999-1-0.json')), true)
    assert.equal(existsSync(join(root, '.coverage', 'v8-2')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('both failing attempts keep both attempt directories', async () => {
  const root = entrypointRoot()
  try {
    writeRun(root, 'coverage-report-failure-always')
    assert.equal(await runVerification({ root, argv: [] }), 1)
    assert.equal(existsSync(join(root, '.coverage', 'v8-1')), true)
    assert.equal(existsSync(join(root, '.coverage', 'v8-2')), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
