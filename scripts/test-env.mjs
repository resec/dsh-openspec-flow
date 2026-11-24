#!/usr/bin/env node
/**
 * Child-process test environment shared by the test entrypoints.
 *
 * A plain run points `NODE_COMPILE_CACHE` at an absolute directory under the
 * repository so the test process and every CLI child it starts reuse compiled
 * bytecode. A coverage run drops an inherited value because Node documents
 * that bytecode deserialised from the cache can make V8 coverage less precise.
 *
 * The path stays absolute: a relative value would resolve inside fixtures.
 *
 * The variables git injects into a hook it runs are dropped: a run started from
 * a `pre-push` hook in a linked worktree would otherwise hand every fixture's
 * `git init` the path of the hosting repository.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** Absolute compile-cache directory shared by every plain test run. */
export const COMPILE_CACHE = join(ROOT, '.cache', 'node-compile')

/** Variables git sets for a process it starts; each one redirects a later `git` command. */
const GIT_INJECTED = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_COMMON_DIR',
  'GIT_PREFIX',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
]

/**
 * Build the environment for a plain test run.
 *
 * @param env - base environment, defaulting to the current process.
 * @returns a copy that carries the compile cache.
 */
export function plainTestEnv(env = process.env) {
  mkdirSync(COMPILE_CACHE, { recursive: true })
  return { ...env, NODE_COMPILE_CACHE: COMPILE_CACHE }
}

/**
 * Build the environment for a coverage run.
 *
 * @param env - base environment, defaulting to the current process.
 * @returns a copy without an inherited compile cache.
 */
export function coverageTestEnv(env = process.env) {
  const copy = { ...env }
  delete copy.NODE_COMPILE_CACHE
  return copy
}

/**
 * Resolve the host temporary directory and report whether that resolved.
 *
 * @param env - base environment, defaulting to the current process.
 * @returns the canonical directory and its resolution state.
 */
function resolveTempDir(env = process.env) {
  const value = env.TMPDIR ?? tmpdir()
  try {
    return { directory: realpathSync.native(value), resolved: true }
  } catch {
    return { directory: value, resolved: false }
  }
}

/**
 * Resolve the temporary directory a child test process should inherit.
 *
 * The fixture root and the path a child process reports for the same directory
 * must be byte-equal. On macOS the default `/var/folders/...` is a symlink to
 * `/private/var/...`, and `getcwd` in the child resolves it, so the literal
 * value would not compare equal. A value that cannot be resolved is kept as
 * inherited rather than failing the run.
 *
 * @param env - base environment, defaulting to the current process.
 * @returns the canonical temporary directory.
 */
function canonicalTempDir(env = process.env) {
  return resolveTempDir(env).directory
}

/**
 * Create the temporary root that collects one run's fixtures.
 *
 * The root sits inside the canonical host temporary directory, so a caller
 * that chose `TMPDIR` keeps that location while its contents stay isolated
 * from earlier runs. When the inherited base cannot be resolved the run
 * proceeds without a root, matching the value the entrypoint always passed on.
 *
 * @param env - base environment, defaulting to the current process.
 * @returns the new root, or undefined when the base cannot be resolved.
 */
export function createRunTempDir(env = process.env) {
  const { directory, resolved } = resolveTempDir(env)
  if (!resolved) return undefined
  return mkdtempSync(join(directory, 'openspec-flow-run-'))
}

/**
 * Remove a run root. A missing or absent root is not an error.
 *
 * @param directory - the root to remove, or undefined.
 */
export function removeRunTempDir(directory) {
  if (directory === undefined) return
  rmSync(directory, { recursive: true, force: true })
}

/**
 * Begin a run's temporary root and the cleanup that ends it.
 *
 * The child environment carries the root as `TMPDIR`. Cleanup is best-effort:
 * a failure reports the path without changing the run's outcome, and the keep
 * switch leaves the root in place and reports where it is.
 *
 * @param env - base environment, defaulting to the current process.
 * @param options - `keep` overrides the switch, defaulting to `DSH_TEST_KEEP_TMP=1`.
 * @returns the root, the child environment and the cleanup callback.
 */
export function beginRunTempDir(env = process.env, { keep = env.DSH_TEST_KEEP_TMP === '1' } = {}) {
  const root = createRunTempDir(env)
  const childEnv = root === undefined ? env : { ...env, TMPDIR: root }
  const finish = () => {
    if (keep) {
      if (root !== undefined) console.error(`test entrypoint: kept the run root at ${root}`)
      return
    }
    try {
      removeRunTempDir(root)
    } catch (error) {
      console.error(`test entrypoint: cannot remove the run root at ${root}: ${error.message}`)
    }
  }
  return { root, env: childEnv, finish }
}

/**
 * Pick the environment for a run.
 *
 * Both runs leave out the git-injected variables; `GIT_CONFIG_GLOBAL` and the
 * other settings a test relies on are passed through.
 *
 * @param coverage - whether the run collects coverage.
 * @param env - base environment, defaulting to the current process.
 * @returns the environment for the child process.
 */
export function testEnvFor(coverage, env = process.env) {
  const child = coverage ? coverageTestEnv(env) : plainTestEnv(env)
  for (const name of GIT_INJECTED) delete child[name]
  return { ...child, TMPDIR: canonicalTempDir(env) }
}
