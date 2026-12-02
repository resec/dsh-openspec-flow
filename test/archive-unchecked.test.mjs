/**
 * Behavioural coverage for the archive gate on unfinished tasks.
 *
 * `development-workflow` requires that a change with incomplete tasks is not
 * archived. The bundled CLI alone does not enforce that: it validates such a
 * change as valid and archives it. The refusal therefore comes from the
 * plugin's own task-count gate, and these cases drive the real CLI through the
 * tool so the counted task state comes from a real `tasks.md`.
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { apply } from '../index.js'
import { clearCache } from '../lib/cache.js'
import { createFakeContext } from './fake-context.mjs'
import { cleanupTempDirs, tempDir } from './temp.mjs'

test.after(cleanupTempDirs)

const CHANGE = 'widget'
const CHANGE_DIR = `openspec/changes/${CHANGE}`
const ARCHIVE_DIR = 'openspec/changes/archive'
const PURPOSE = 'Defines the capability behavior that the archive task-gate test needs.'

/**
 * Write one file under a fixture root.
 * @param root - fixture root.
 * @param path - relative path.
 * @param text - file content.
 */
function writeFile(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

/**
 * Build a minimal OpenSpec project with one active change.
 * @param tasks - the change's `tasks.md` content.
 * @returns the temporary project root.
 */
function makeProject(tasks) {
  const root = tempDir('dsh-archive-unchecked-')
  writeFile(root, 'openspec/config.yaml', 'schema: spec-driven\n')
  writeFile(root, 'openspec/specs/cap/spec.md', [
    '# cap',
    '',
    '## Purpose',
    '',
    PURPOSE,
    '',
    '## Requirements',
    '',
    '### Requirement: Thing',
    '',
    'The system SHALL do a thing.',
    '',
    '#### Scenario: It works',
    '',
    '- **WHEN** x',
    '- **THEN** y',
    '',
  ].join('\n'))
  writeFile(root, `openspec/changes/${CHANGE}/proposal.md`, '# Widget\n\n## Why\n\nA thing.\n')
  writeFile(root, `openspec/changes/${CHANGE}/specs/cap/spec.md`, [
    '## ADDED Requirements',
    '',
    '### Requirement: Another thing',
    '',
    'The system SHALL do another thing.',
    '',
    '#### Scenario: It works too',
    '',
    '- **WHEN** x',
    '- **THEN** z',
    '',
  ].join('\n'))
  writeFile(root, `openspec/changes/${CHANGE}/tasks.md`, tasks)
  return root
}

/**
 * Load the plugin against a project so the tool drives the real bundled CLI.
 * @param root - project root.
 * @returns the fake host context.
 */
function openProject(root) {
  clearCache()
  const fake = createFakeContext({ cwd: root, spawnMode: 'process' })
  apply(fake.ctx, { timeoutMs: 30_000 })
  return fake
}

/**
 * Call `openspec_archive` the way an agent would.
 * @param fake - host context from `openProject`.
 * @returns the tool result.
 */
async function archive(fake) {
  const tool = fake.tools.get('openspec_archive')
  assert.ok(tool, 'openspec_archive is registered')
  return await tool.execute(
    { change: CHANGE },
    { agent: { id: 'archive-unchecked-test' }, signal: new AbortController().signal },
  )
}

const ONE_UNCHECKED = '# Tasks\n\n## 1. Work\n\n- [x] 1.1 Done\n- [ ] 1.2 Pending\n'
const TWO_UNCHECKED = '# Tasks\n\n## 1. Work\n\n- [x] 1.1 Done\n- [ ] 1.2 Pending\n- [ ] 1.3 Pending\n'
const ALL_CHECKED = '# Tasks\n\n## 1. Work\n\n- [x] 1.1 Done\n- [x] 1.2 Pending\n'

test('refuses to archive a change whose task is unchecked and names it', async () => {
  const root = makeProject(ONE_UNCHECKED)
  const fake = openProject(root)

  await assert.rejects(archive(fake), {
    message: "Change 'widget' still has 1 incomplete task(s). Finish them before archiving.",
  })
  assert.equal(
    readFileSync(join(root, CHANGE_DIR, 'tasks.md'), 'utf8'),
    ONE_UNCHECKED,
    'the task file is left untouched',
  )
  assert.equal(existsSync(join(root, CHANGE_DIR)), true, 'the change stays active')
  assert.equal(existsSync(join(root, ARCHIVE_DIR)), false, 'nothing moved into the archive')
})

test('counts every unchecked task in the refusal', async () => {
  const root = makeProject(TWO_UNCHECKED)
  const fake = openProject(root)

  await assert.rejects(archive(fake), {
    message: "Change 'widget' still has 2 incomplete task(s). Finish them before archiving.",
  })
  assert.equal(existsSync(join(root, ARCHIVE_DIR)), false)
})

test('archives the same change once the task is checked', async () => {
  const root = makeProject(ALL_CHECKED)
  const fake = openProject(root)

  const result = await archive(fake)
  assert.equal(result.valid, true)
  assert.equal(result.archived, true)
  assert.match(result.archivedAs, /-widget$/u)
  assert.ok(result.path.startsWith(`${ARCHIVE_DIR}/`), result.path)
  assert.equal(existsSync(join(root, result.path)), true)
  assert.equal(existsSync(join(root, CHANGE_DIR)), false, 'the active change is gone')
})
