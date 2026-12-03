#!/usr/bin/env node
/**
 * Retry decision and preserved-attempt paths for the coverage entrypoint.
 *
 * Node's test runner merges the V8 coverage files it collected at the end of a
 * run. A zero-byte file makes that merge throw, and the runner exits non-zero
 * after every test already passed. The messages below are the only signal that
 * separates this failure from a failing test, so they are pinned here and
 * covered by unit tests.
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * How much of the run's output the classifier keeps.
 *
 * The markers arrive in the last lines of the run, so a bounded tail is enough
 * and a runaway log cannot exhaust memory.
 */
export const TAIL_LIMIT = 128 * 1024

/**
 * The message Node's coverage merge throws for a zero-byte file.
 * Source: `lib/internal/test_runner/coverage.js`, `readCoverageFile()`.
 */
export const EMPTY_COVERAGE_MARKER = 'coverage file is empty'

/**
 * The warning the runner prints when it cannot build the coverage report.
 * Source: `lib/internal/test_runner/harness.js`, `collectCoverage()`.
 */
export const COVERAGE_WARNING_PATTERN = /^ℹ Warning: Could not report code coverage\./u

/** Strip the escape sequences a colorized reporter wraps around a diagnostic. */
function stripAnsi(text) {
  return text.replace(/\u001b\[[0-9;]*m/gu, '')
}

/**
 * One run-level counter line, such as `ℹ fail 0`.
 *
 * The root test emits the counters (`tests`, `pass`, `fail`, ...) as
 * `test:diagnostic` events, and the reporter configured in
 * `scripts/run-tests.mjs` renders each diagnostic as `ℹ <message>`; its
 * `test:summary` handler prints the failing tests only, so the counter text
 * comes from the diagnostic. The run's own counters are the last ones printed,
 * so the final match is the run's verdict and a line an earlier test echoed
 * into the same stream cannot satisfy it.
 */
export const FAIL_COUNTER_PATTERN = /^ℹ fail (\d+)\s*$/u

/**
 * Create a bounded tail buffer for a run's output.
 *
 * @param limit - maximum number of characters to keep.
 * @returns the buffer with `append` and `text`.
 */
export function createTailBuffer(limit = TAIL_LIMIT) {
  let tail = ''
  return {
    append(chunk) {
      tail += chunk
      if (tail.length > limit) tail = tail.slice(tail.length - limit)
    },
    text() {
      return tail
    },
  }
}

/**
 * Decide whether a failed run should be repeated.
 *
 * The run must have exited with a non-zero status, must not have been killed by
 * a signal, must carry the runner's coverage warning, and its last fail counter
 * must read zero. Anchoring on the last counter keeps a summary that a test
 * echoed into the same stream from standing in for the run's own verdict.
 * Escape sequences are stripped first, so a colorized log classifies the same
 * way as a plain one.
 *
 * @param run - the exit status, the terminating signal and the output tail.
 * @returns true when the failure is only the coverage report.
 */
export function isCoverageReportFailure({ status, signal = null, tail }) {
  if (typeof status !== 'number' || status === 0) return false
  if (signal !== null && signal !== undefined) return false
  if (typeof tail !== 'string') return false
  const text = stripAnsi(tail)
  const lines = text.split('\n')
  if (!text.includes(EMPTY_COVERAGE_MARKER)) return false
  if (!lines.some((line) => COVERAGE_WARNING_PATTERN.test(line))) return false
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const counter = FAIL_COUNTER_PATTERN.exec(lines[index])
    if (counter !== null) return counter[1] === '0'
  }
  return false
}

/**
 * Name the directory one coverage attempt writes its V8 coverage files into.
 *
 * The entrypoint passes this path as `NODE_V8_COVERAGE`. Node's coverage
 * cleanup copies the attempt's files there before deleting its own temporary
 * directory, so a zero-byte file survives the run.
 *
 * @param root - repository root.
 * @param attempt - 1-based attempt number.
 * @returns the absolute directory path.
 */
export function preservedAttemptDirectory(root, attempt) {
  return resolve(root, '.coverage', `v8-${String(attempt)}`)
}

/**
 * List the zero-byte coverage files an attempt left behind.
 *
 * @param directory - the attempt's coverage directory.
 * @returns sorted file names, empty when the directory is absent or clean.
 */
export function emptyCoverageFiles(directory) {
  if (!existsSync(directory)) return []
  const names = []
  for (const name of readdirSync(directory).sort()) {
    if (!name.startsWith('coverage-') || !name.endsWith('.json')) continue
    try {
      if (statSync(join(directory, name)).size === 0) names.push(name)
    } catch {
      // The file disappeared between the listing and the stat; it is not evidence.
    }
  }
  return names
}
