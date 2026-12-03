import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  createTailBuffer,
  EMPTY_COVERAGE_MARKER,
  emptyCoverageFiles,
  isCoverageReportFailure,
  preservedAttemptDirectory,
  TAIL_LIMIT,
} from '../scripts/coverage-run-retry.mjs'

const emptyCoverageTail = (failures = 0) => [
  'ℹ Warning: Could not report code coverage. Error [ERR_OPERATION_FAILED]: Operation failed:',
  `  ${EMPTY_COVERAGE_MARKER}: /tmp/run/node-coverage-X/coverage-43550-1796306933375-0.json`,
  'ℹ tests 2077',
  'ℹ pass 2077',
  `ℹ fail ${String(failures)}`,
].join('\n')

test('both markers on a non-zero status request a repeat', () => {
  assert.equal(isCoverageReportFailure({ status: 1, tail: emptyCoverageTail() }), true)
})

test('a failing test keeps the failure', () => {
  assert.equal(isCoverageReportFailure({ status: 1, tail: emptyCoverageTail(3) }), false)
})

test('a tail without the summary keeps the failure', () => {
  const tail = `ℹ Warning: Could not report code coverage\n  ${EMPTY_COVERAGE_MARKER}: /tmp/x.json`
  assert.equal(isCoverageReportFailure({ status: 1, tail }), false)
})

test('a clean run is not repeated', () => {
  assert.equal(isCoverageReportFailure({ status: 0, tail: emptyCoverageTail() }), false)
})

test('a signal-terminated run is not repeated', () => {
  assert.equal(isCoverageReportFailure({ status: null, signal: 'SIGTERM', tail: emptyCoverageTail() }), false)
})

test('an echoed summary cannot stand in for the run verdict', () => {
  const echoed = [
    emptyCoverageTail(),
    'ℹ tests 2077',
    'ℹ pass 2075',
    'ℹ fail 2',
  ].join('\n')
  assert.equal(isCoverageReportFailure({ status: 1, tail: echoed }), false)
})

test('a colorized tail classifies the same way', () => {
  const colorize = (line) => `\u001b[34m${line}\u001b[39m`
  const colored = emptyCoverageTail().split('\n').map(colorize).join('\n')
  assert.equal(isCoverageReportFailure({ status: 1, tail: colored }), true)
  const failed = emptyCoverageTail(2).split('\n').map(colorize).join('\n')
  assert.equal(isCoverageReportFailure({ status: 1, tail: failed }), false)
})

test('a reworded message is not repeated', () => {
  const reworded = emptyCoverageTail().replace(EMPTY_COVERAGE_MARKER, 'coverage file was empty')
  assert.equal(isCoverageReportFailure({ status: 1, tail: reworded }), false)
})

test('the tail buffer keeps the last characters', () => {
  const buffer = createTailBuffer(16)
  buffer.append('0123456789')
  buffer.append('abcdefghij')
  assert.equal(buffer.text().length, 16)
  assert.equal(buffer.text(), '456789abcdefghij')
  assert.equal(buffer.text().endsWith('abcdefghij'), true)
  assert.equal(TAIL_LIMIT, 128 * 1024)
})

test('an attempt directory sits under the ignored coverage directory', () => {
  assert.equal(preservedAttemptDirectory('/repo', 2), join('/repo', '.coverage', 'v8-2'))
})

test('only zero-byte coverage files are listed', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'coverage-run-retry-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, 'coverage-1-1-0.json'), '')
  writeFileSync(join(root, 'coverage-2-2-0.json'), '{"result":[]}')
  writeFileSync(join(root, 'other.json'), '')
  assert.deepEqual(emptyCoverageFiles(root), ['coverage-1-1-0.json'])
  assert.deepEqual(emptyCoverageFiles(join(root, 'missing')), [])
})
