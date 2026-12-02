import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { devNull } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { isGeneratedSkillPath } from '../scripts/check-generated-skills.mjs'
import { cleanupTempDirs, tempDir } from './temp.mjs'
import { PROBE_ROOT } from './review-fixtures.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const GENERATED_SKILL_IGNORE = /^\*\*\/skills\/openspec-\*\/$/m

test.after(cleanupTempDirs)

/**
 * Ask git whether one path is ignored by the rules of a fixture repository.
 * @param root - fixture repository root holding the ignore rules.
 * @param path - repository-relative path to check; it may be absent on disk.
 * @returns the `git check-ignore -v --no-index` result.
 */
function checkIgnore(root, path) {
  return spawnSync('git', ['check-ignore', '-v', '--no-index', path], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_SYSTEM: devNull },
  })
}

test('the root and nested ignore rules cover review records', () => {
  const rootIgnore = readFileSync(join(ROOT, '.gitignore'), 'utf8')
  assert.match(rootIgnore, /^openspec\/\.review\/$/m)
  const nestedIgnore = readFileSync(join(ROOT, 'openspec', '.gitignore'), 'utf8')
  assert.match(nestedIgnore, /^\.review\/$/m)
})

test('the root .gitignore ignores OpenSpec-generated skill copies', (t) => {
  const rootIgnore = readFileSync(join(ROOT, '.gitignore'), 'utf8')
  assert.match(rootIgnore, GENERATED_SKILL_IGNORE, 'the root .gitignore lost the generated skill rule')

  const root = tempDir('openspec-flow-ignore-')
  const init = spawnSync('git', ['init', '--quiet', root], { encoding: 'utf8' })
  if (init.error || init.status !== 0) {
    t.skip('git is unavailable')
    return
  }
  writeFileSync(join(root, '.gitignore'), rootIgnore)

  const generated = checkIgnore(root, '.dsh/skills/openspec-propose/SKILL.md')
  assert.equal(generated.status, 0, `a generated skill copy is not ignored: ${generated.stderr}`)
  const rule = /^\S+:\d+:(\*\*\/skills\/openspec-\*\/)\t/u.exec(generated.stdout)
  assert.ok(rule, `git check-ignore reports another rule: ${generated.stdout.trim()}`)
  assert.equal(rule[1], '**/skills/openspec-*/', 'the rule that ignores a generated copy is not the skill rule')

  const own = checkIgnore(root, 'skills/openspec-propose/SKILL.md')
  assert.equal(own.status, 1, 'the repository root skill must stay trackable')
})

test('the tracked tree carries no generated OpenSpec skill copies', (t) => {
  const result = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
  if (result.error || result.status !== 0) {
    t.skip('git is unavailable')
    return
  }
  const files = result.stdout.split('\n').filter(Boolean)
  const generated = files.filter((path) => isGeneratedSkillPath(path))
  assert.deepEqual(generated, [], `generated skill paths are tracked: ${generated.join(', ')}`)
  assert.ok(files.includes('skills/openspec-propose/SKILL.md'), 'the root plugin skill is missing')
})

test('review probe fixtures stay inside the repository and are tracked', (t) => {
  assert.ok(PROBE_ROOT.startsWith(ROOT), `fixture path escapes the repository: ${PROBE_ROOT}`)

  const testDir = fileURLToPath(new URL('.', import.meta.url))
  const offenders = readdirSync(testDir)
    .filter((name) => name.endsWith('.test.mjs') && name !== 'repo-layout.test.mjs')
    .filter((name) => {
      const source = readFileSync(join(testDir, name), 'utf8')
      return source.includes('.probe') || /(?:const|let|var)\s+PROBE_ROOT\b/.test(source)
    })
  assert.deepEqual(offenders, [], `test modules define their own probe path: ${offenders.join(', ')}`)

  const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT, encoding: 'utf8' })
  if (inside.error || inside.status !== 0) {
    t.skip('git is unavailable')
    return
  }

  const prefix = 'test/fixtures/probe/openspec'
  const tracked = spawnSync('git', ['ls-files', prefix], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(tracked.status, 0, `git ls-files failed: ${tracked.stderr}`)
  const trackedPaths = tracked.stdout.trim().split('\n').filter(Boolean).sort()
  const fixturePaths = readdirSync(PROBE_ROOT, { recursive: true })
    .filter((name) => statSync(join(PROBE_ROOT, name)).isFile())
    .map((name) => `${prefix}/${name}`.replaceAll('\\', '/'))
    .sort()
  assert.equal(fixturePaths.length, 8, `unexpected fixture file count: ${fixturePaths.length}`)
  assert.deepEqual(trackedPaths, fixturePaths, 'every fixture file must be tracked')
})
