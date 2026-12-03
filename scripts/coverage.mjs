#!/usr/bin/env node
/**
 * Run the instrumented test suites and evaluate the coverage gate.
 *
 * This is the only command that runs tests for the coverage gate. It never
 * runs a plain test pass first. A passing enforce run records the coverage
 * stamp the pre-push hook may reuse; a failing one clears it.
 *
 * A run can pass every test and still exit non-zero when Node's coverage merge
 * reads a zero-byte file. That one failure is repeated once, because the merge
 * rejects the file by design and the tests already proved the tree. Any other
 * failure is reported at once.
 */

import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { assertCurrentNode } from './node-version.mjs'
import { GateError, resolveMode, runGate } from './coverage-gate.mjs'
import { clearStampOnFailure, writeStamp } from './coverage-stamp.mjs'
import {
  createTailBuffer,
  emptyCoverageFiles,
  isCoverageReportFailure,
  preservedAttemptDirectory,
} from './coverage-run-retry.mjs'
import { DEFAULT_CONCURRENCY } from './run-tests.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** How many times one verification may run the suite. */
export const MAX_ATTEMPTS = 2

/**
 * Build the argv that starts the test run behind the coverage gate.
 * @param root - repository root.
 * @param concurrency - test-file concurrency.
 * @returns the argv for the run-tests entrypoint.
 */
export function buildRunnerArgv(root, concurrency = DEFAULT_CONCURRENCY) {
  return [join(root, 'scripts', 'run-tests.mjs'), 'all', '--', `--test-concurrency=${concurrency}`]
}

/**
 * @param argv - command-line arguments.
 * @returns parsed options.
 */
export function parseArgs(argv) {
  const options = {
    mode: undefined,
    base: 'refs/remotes/origin/main',
    updateBaseline: false,
    allowLower: false,
    reason: null,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--check') options.mode = 'enforce'
    else if (arg === '--report-only') options.mode = 'report'
    else if (arg === '--update-baseline') options.updateBaseline = true
    else if (arg === '--allow-lower') options.allowLower = true
    else if (arg === '--base') options.base = argv[++index]
    else if (arg === '--reason') options.reason = argv[++index]
    else throw new GateError(`unknown argument: ${arg}`)
  }
  if (options.allowLower && !options.reason) throw new GateError('--allow-lower requires --reason')
  return options
}

/**
 * Record the stamp without letting a writer fault change the verdict.
 *
 * @param options - repository root and the merge base the gate resolved.
 */
function recordStamp({ root, base }) {
  try {
    const result = writeStamp({ root, base })
    if (!result.written) process.stderr.write(`coverage stamp: ${result.reason}\n`)
  } catch (error) {
    process.stderr.write(`coverage stamp: ${error.message}\n`)
  }
}

/**
 * @param options - repository root, the effective mode and the baseline flag.
 */
function clearStamp({ root, mode, updateBaseline }) {
  try {
    const result = clearStampOnFailure({ root, mode, updateBaseline })
    if (result.cleared) process.stderr.write(`coverage stamp: ${result.reason}\n`)
  } catch (error) {
    process.stderr.write(`coverage stamp: ${error.message}\n`)
  }
}

/**
 * Run one instrumented attempt and forward its output.
 *
 * The child's streams are piped so the entrypoint can read the tail that
 * decides a repeat, and every chunk is written through to the matching parent
 * stream unchanged. The attempt's `NODE_V8_COVERAGE` points under `.coverage/`
 * so Node's coverage cleanup keeps the files, a zero-byte one included, before
 * it deletes its own temporary directory.
 *
 * @param options - repository root, the 1-based attempt number and a spawn override.
 * @returns a promise of the exit status, the signal, the spawn error and the tail.
 */
export function runAttempt({ root, attempt, spawnRun = spawn }) {
  const directory = preservedAttemptDirectory(root, attempt)
  const tail = createTailBuffer()
  const child = spawnRun(process.execPath, buildRunnerArgv(root), {
    cwd: root,
    stdio: ['inherit', 'pipe', 'pipe'],
    env: { ...process.env, COVERAGE: '1', NODE_V8_COVERAGE: directory },
  })
  const forward = (stream) => (chunk) => {
    stream.write(chunk)
    tail.append(String(chunk))
  }
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', forward(process.stdout))
  child.stderr?.on('data', forward(process.stderr))
  return new Promise((resolve) => {
    child.once('error', (error) => resolve({ status: null, signal: null, error, tail: tail.text() }))
    child.once('close', (status, signal) => resolve({ status, signal, error: null, tail: tail.text() }))
  })
}

/**
 * Keep the attempt's coverage files when it left an empty one, otherwise drop them.
 *
 * The kept directory names the process that wrote the empty file: the file name
 * carries its pid and the moment it exited.
 *
 * @param options - repository root and the 1-based attempt number.
 * @returns the empty files that were kept, empty when nothing was kept.
 */
export function keepAttemptEvidence({ root, attempt }) {
  const directory = preservedAttemptDirectory(root, attempt)
  const empty = emptyCoverageFiles(directory)
  if (empty.length === 0) {
    rmSync(directory, { recursive: true, force: true })
    return []
  }
  const listed = empty.slice(0, 5).join(', ')
  const extra = empty.length > 5 ? ` (+${String(empty.length - 5)} more)` : ''
  process.stderr.write(`coverage: kept the V8 coverage files of attempt ${String(attempt)} at ${directory}\n`)
  process.stderr.write(`coverage: empty coverage files: ${listed}${extra}\n`)
  return empty
}

/**
 * Run the instrumented suite once, repeating it at most once for a
 * coverage-report failure, then evaluate the gate and maintain the stamp.
 *
 * Preflight and argument failures run before the suite and before any stamp
 * decision, so they leave a recorded stamp untouched. The stamp is decided on
 * the final attempt only: nothing is written or cleared between attempts.
 *
 * @param options - repository root, CLI arguments and the Node version to check.
 * @returns process exit code.
 */
export async function runVerification({ root = ROOT, argv = process.argv.slice(2), version = process.version } = {}) {
  const options = parseArgs(argv)
  assertCurrentNode({ root, version })
  const mode = resolveMode(root, options.mode)
  rmSync(join(root, '.coverage'), { recursive: true, force: true })
  let result
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    result = await runAttempt({ root, attempt })
    if (result.error) throw result.error
    keepAttemptEvidence({ root, attempt })
    if (result.status === 0) break
    if (!isCoverageReportFailure(result)) break
    if (attempt < MAX_ATTEMPTS) rmSync(join(root, '.coverage', 'plugin.info'), { force: true })
  }
  if (result.status !== 0) {
    clearStamp({ root, mode, updateBaseline: options.updateBaseline })
    return result.status ?? 1
  }
  let code
  try {
    code = await runGate({
      root,
      mode: options.mode,
      base: options.base,
      updateBaseline: options.updateBaseline,
      allowLower: options.allowLower,
      reason: options.reason,
      onEnforcePass: ({ base }) => recordStamp({ root, base }),
      onEnforceFail: () => clearStamp({ root, mode, updateBaseline: options.updateBaseline }),
    })
  } catch (error) {
    clearStamp({ root, mode, updateBaseline: options.updateBaseline })
    throw error
  }
  return code
}

async function main() {
  try {
    process.exitCode = await runVerification()
  } catch (error) {
    console.error(`coverage: ${error.message}`)
    console.error('Activate a Node 24 runtime that satisfies engines.node and retry; no version manager is invoked automatically.')
    process.exitCode = error.exitCode ?? 2
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main()
}
