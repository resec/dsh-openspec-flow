import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { initFixtureRepo } from './git-fixture.mjs'
import {
  classifyGeneratedSkill,
  hasGeneratedFrontmatter,
  isGeneratedSkillPath,
  parseArguments,
} from '../scripts/check-generated-skills.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const CHECK_SCRIPT = join(ROOT, 'scripts', 'check-generated-skills.mjs')

const GENERATED = [
  '---',
  'name: openspec-propose',
  'description: Propose a new change.',
  'allowed-tools: Bash(openspec:*)',
  'license: MIT',
  'compatibility: Requires openspec CLI.',
  'metadata:',
  '  author: openspec',
  '  version: "1.0"',
  '  generatedBy: "2.0.0"',
  '---',
  '',
  'Body',
].join('\n')

const ROOT_SKILL = [
  '---',
  'name: openspec-propose',
  'description: Propose with the plugin tools.',
  'whenToUse: The user wants a change.',
  'metadata:',
  '  generatedBy: dsh-openspec-flow@0.10.0',
  '  upstream: openspec@2.2.0',
  '---',
  '',
  'Body',
].join('\n')

test('recognizes generated skill paths but allows the repository root skills', () => {
  assert.equal(isGeneratedSkillPath('.dsh/skills/openspec-propose/SKILL.md'), true)
  assert.equal(isGeneratedSkillPath('.agents/skills/openspec-apply-change/SKILL.md'), true)
  assert.equal(isGeneratedSkillPath('docs/skills/openspec-propose/SKILL.md'), true)
  assert.equal(isGeneratedSkillPath('skills/openspec-propose/SKILL.md'), false)
  assert.equal(isGeneratedSkillPath('skills/other/SKILL.md'), false)
})

test('recognizes generated frontmatter and not the root skill format', () => {
  assert.equal(hasGeneratedFrontmatter(GENERATED), true)
  assert.equal(hasGeneratedFrontmatter(ROOT_SKILL), false)
  assert.equal(hasGeneratedFrontmatter('name: openspec-propose\nallowed-tools: x\n'), false)
})

test('classifies a renamed generated file by content', () => {
  const result = classifyGeneratedSkill({
    path: 'docs/copied-skill.md',
    content: GENERATED,
  })
  assert.equal(result.generated, true)
  assert.match(result.reason, /frontmatter/)
})

test('accepts an ordinary document that mentions a skill name', () => {
  const result = classifyGeneratedSkill({
    path: 'docs/contributing.md',
    content: 'Run the `openspec-propose` skill.',
  })
  assert.equal(result.generated, false)
})

test('parses the base and workspace forms', () => {
  assert.deepEqual(parseArguments(['--base', 'abc']), { base: 'abc', workspace: false })
  assert.deepEqual(parseArguments(['--base=abc']), { base: 'abc', workspace: false })
  assert.deepEqual(parseArguments(['--workspace']), { base: undefined, workspace: true })
  assert.throws(() => parseArguments(['--bogus']), /unknown option/)
})

test('the CLI accepts a separate base value', (t) => {
  const result = spawnSync(
    process.execPath,
    [join(ROOT, 'scripts', 'check-generated-skills.mjs'), '--base', 'HEAD'],
    { cwd: ROOT, encoding: 'utf8' },
  )
  if (result.error) {
    t.skip('git is unavailable')
    return
  }
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /generated skill check: ok/)
})

/**
 * Run git in a fixture repository.
 * @param cwd - fixture root.
 * @param args - git arguments.
 * @returns trimmed stdout.
 */
function gitRun(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

/**
 * Write a file under the fixture root.
 * @param root - fixture root.
 * @param path - relative path.
 * @param text - content.
 */
function writeFileAt(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

/**
 * Build a repository whose base commit carries a root skill and a generated copy.
 * @param t - test context, skipped when git is unavailable.
 * @returns `{ root, base }`, with the script copied under the fixture.
 */
function makeRepo(t) {
  const probe = spawnSync('git', ['--version'], { encoding: 'utf8' })
  if (probe.error || probe.status !== 0) {
    t.skip('git is unavailable')
    return undefined
  }
  const root = mkdtempSync(join(tmpdir(), 'dsh-generated-skills-'))
  initFixtureRepo(root, ['-q', '-b', 'main'])
  gitRun(root, ['config', 'user.email', 'test@example.test'])
  gitRun(root, ['config', 'user.name', 'Test'])
  writeFileAt(root, 'skills/openspec-propose/SKILL.md', ROOT_SKILL)
  writeFileAt(root, '.dsh/skills/openspec-archive/SKILL.md', GENERATED)
  writeFileAt(root, 'README.md', '# Fixture\n')
  gitRun(root, ['add', '-A'])
  gitRun(root, ['commit', '-qm', 'base'])
  const base = gitRun(root, ['rev-parse', 'HEAD'])
  mkdirSync(join(root, 'scripts'), { recursive: true })
  copyFileSync(CHECK_SCRIPT, join(root, 'scripts', 'check-generated-skills.mjs'))
  gitRun(root, ['checkout', '-q', '-b', 'pull-request'])
  return { root, base }
}

function spawnCheck(root, base) {
  return spawnSync(
    process.execPath,
    [join(root, 'scripts', 'check-generated-skills.mjs'), '--base', base],
    { cwd: root, encoding: 'utf8' },
  )
}

test('rejects an added generated skill copy', (t) => {
  const fixture = makeRepo(t)
  if (!fixture) return
  const { root, base } = fixture
  try {
    writeFileAt(root, '.dsh/skills/openspec-explore/SKILL.md', GENERATED)
    gitRun(root, ['add', '-A'])
    gitRun(root, ['commit', '-qm', 'add generated copy'])
    const result = spawnCheck(root, base)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /\.dsh\/skills\/openspec-explore\/SKILL\.md \(generated path\)/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('rejects a modified generated skill copy', (t) => {
  const fixture = makeRepo(t)
  if (!fixture) return
  const { root, base } = fixture
  try {
    writeFileAt(root, '.dsh/skills/openspec-archive/SKILL.md', `${GENERATED}\nMore\n`)
    gitRun(root, ['add', '-A'])
    gitRun(root, ['commit', '-qm', 'edit generated copy'])
    const result = spawnCheck(root, base)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /\.dsh\/skills\/openspec-archive\/SKILL\.md \(generated path\)/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('rejects a generated skill copy moved out of the root skills', (t) => {
  const fixture = makeRepo(t)
  if (!fixture) return
  const { root, base } = fixture
  try {
    mkdirSync(join(root, '.agents', 'skills', 'openspec-propose'), { recursive: true })
    gitRun(root, ['mv', 'skills/openspec-propose/SKILL.md', '.agents/skills/openspec-propose/SKILL.md'])
    gitRun(root, ['commit', '-qm', 'rename into a generated path'])
    const names = gitRun(root, ['diff', '--name-only', '--diff-filter=R', `${base}...HEAD`])
    assert.equal(names, '.agents/skills/openspec-propose/SKILL.md')
    const result = spawnCheck(root, base)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /\.agents\/skills\/openspec-propose\/SKILL\.md \(generated path\)/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('allows a rename between the repository root skills', (t) => {
  const fixture = makeRepo(t)
  if (!fixture) return
  const { root, base } = fixture
  try {
    mkdirSync(join(root, 'skills', 'openspec-explore'), { recursive: true })
    gitRun(root, ['mv', 'skills/openspec-propose/SKILL.md', 'skills/openspec-explore/SKILL.md'])
    gitRun(root, ['commit', '-qm', 'rename within the root skills'])
    const result = spawnCheck(root, base)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /generated skill check: ok/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
