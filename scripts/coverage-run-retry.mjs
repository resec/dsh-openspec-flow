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
 * The spec reporter's summary line for a run with no failing test.
 * Source: `lib/internal/test_runner/reporter/spec.js`.
 */
export const NO_FAILURES_MARKER = 'ℹ fail 0'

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
 * a signal, and its output must carry both the empty-coverage message and the
 * no-failing-test summary. Every other outcome is reported as it is.
 *
 * @param run - the exit status, the terminating signal and the output tail.
 * @returns true when the failure is only the coverage report.
 */
export function isCoverageReportFailure({ status, signal = null, tail }) {
  if (typeof status !== 'number' || status === 0) return false
  if (signal !== null && signal !== undefined) return false
  if (typeof tail !== 'string') return false
  return tail.includes(EMPTY_COVERAGE_MARKER) && tail.includes(NO_FAILURES_MARKER)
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
