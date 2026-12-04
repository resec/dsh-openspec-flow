/**
 * Apply-loop tools: start/resume apply and mark one or more tasks done.
 *
 * @module dsh-openspec-flow/tools/apply
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { cacheKey, removeCache } from '../cache.js'
import { runOpenSpec, throwIfOnlyStatus } from '../openspec.js'
import { releaseApplyLocks } from '../review/apply-lock.js'
import { gitCommit, isGitRepository } from '../review/store.js'
import { acquireStoreApplyLock, applyLockBlocker, applyLockBlockedError, inspectApplyLocks, releaseApplyLocks as releaseStoreLocks } from '../review/apply-lock.js'
import { commitMarks, ensureEntry, loadApplyState, projectApply, projectMark, projectStoreList, resolveMarks } from '../state.js'
import { assertDraftReviewReady } from './review.js'
import { createOrReuseApplyWorktree } from '../worktree/create.js'

/**
 * Prepare a new apply worktree's toolchain before the apply state is published.
 * @param options - worktree path and signal.
 */
export function prepareApplyWorktree({ worktree }) {
  const script = join(worktree, 'scripts', 'bootstrap.sh')
  if (!existsSync(script)) {
    throw new Error(`the apply worktree at ${worktree} has no bootstrap entrypoint; remove and recreate it after this change lands`)
  }
  const result = spawnSync('bash', [script, '--deps-only'], { cwd: worktree, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`the apply worktree environment preparation failed in ${worktree} (exit ${String(result.status ?? 'unknown')})`)
  }
}
import { applyWorktreeFor, mainWorktreeRoot, readApplyState } from '../worktree/state.js'
import {
  APPLY_STATE_SCHEMA,
  CONTEXT_FILES_SCHEMA,
  INSTRUCTION_SCHEMA,
  MARK_STATE_SCHEMA,
  NEXT_SCHEMA,
  PROGRESS_SCHEMA,
  ROOT_SCHEMA,
  markInterrupted,
  optionalLine,
  optionalSourcePath,
  optionalStore,
  renderJson,
  requireChange,
  requireTaskIds,
  sessionCwd,
  taskNotFound,
} from './shared.js'

/** The recorded statuses that mean apply already started. */
const STARTED_APPLY_STATUSES = new Set(['active', 'landing'])

/**
 * The recorded state when this call resumes an apply that already started.
 * @param mainRoot - absolute main worktree root.
 * @param store - optional store id.
 * @param change - change name.
 * @returns the active or landing state whose worktree exists, or undefined.
 */
function startedApplyState(mainRoot, store, change) {
  const state = readApplyState(mainRoot, store, change)
  if (state === undefined || !STARTED_APPLY_STATUSES.has(state.status)) return undefined
  return existsSync(state.worktree) ? state : undefined
}

/**
 * Resolve a registered store's root without reading the change directory.
 *
 * A started resync has no change context, and a store change's planning copy
 * lives in the store, so the registry is the only source this entry can read.
 * @param ctx - host context.
 * @param settings - resolved plugin settings.
 * @param cwd - session working directory.
 * @param store - registered store id.
 * @param signal - cancellation.
 * @returns the store root.
 */
async function resolveStoreRoot(ctx, settings, cwd, store, signal) {
  const { json } = await runOpenSpec(ctx, settings, cwd, ['store', 'list', '--json'], signal)
  throwIfOnlyStatus(json, ['stores'])
  const entry = projectStoreList(json).stores.find((item) => item.id === store)
  const root = entry === undefined ? '' : entry.root
  if (root === '') {
    throw new Error(`the store '${store}' is not registered for this project; run openspec_store_list and pass a registered store id`)
  }
  return root
}

/**
 * Register `openspec_apply_next`.
 * @param ctx - host context.
 * @param settings - resolved plugin settings.
 * @returns nothing.
 */
export function registerApplyNextTool(ctx, settings) {
  ctx.effect(() => ctx.tools.register({
    name: 'openspec_apply_next',
    description: 'Start or resume OpenSpec apply in one compact call: state, progress, the next pending task with its exact file and line, context files, the current step\'s instruction, and the project context and apply guidance when configured. Call it once per apply session; after each task or batch use openspec_mark_task_done instead of calling this again. Only the built-in spec-driven schema is supported; custom or shadowed schemas are rejected.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['change'],
      properties: {
        change: {
          type: 'string',
          description: 'Change name, exactly as the list action reports it.',
        },
        store: {
          type: 'string',
          description: 'Registered store id.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['change', 'schema', 'state', 'progress', 'taskCount', 'contextFiles'],
        properties: {
          change: { type: 'string' },
          schema: { type: 'string' },
          state: APPLY_STATE_SCHEMA,
          progress: PROGRESS_SCHEMA,
          taskCount: {
            type: 'number',
            description: 'Tasks with text after the checkbox. Text-less checkboxes count in progress but not here.',
          },
          next: NEXT_SCHEMA,
          contextFiles: CONTEXT_FILES_SCHEMA,
          instruction: INSTRUCTION_SCHEMA,
          context: {
            type: 'string',
            description: 'Project context from openspec/config.yaml when configured; it applies to the apply operation.',
          },
          guidance: {
            type: 'array',
            items: { type: 'string' },
            description: 'Apply guidance from openspec/config.yaml when configured.',
          },
          root: ROOT_SCHEMA,
          missingArtifacts: {
            type: 'array',
            items: { type: 'string' },
            description: 'Required artifacts that do not exist yet; present only when apply is blocked.',
          },
          warnings: {
            type: 'array',
            items: { type: 'string' },
            description: 'Warnings about tracking evidence or apply state.',
          },
          worktree: {
            type: 'object',
            additionalProperties: false,
            required: ['path', 'branch', 'base', 'mainRoot'],
            properties: {
              path: { type: 'string', description: 'Apply worktree path relative to root.path.' },
              branch: { type: 'string' },
              base: { type: 'string' },
              mainRoot: { type: 'string', description: 'Absolute main worktree root.' },
            },
            description: 'Present for a git worktree apply.',
          },
        },
      },
      render: renderJson,
    },
    async execute(args, exec) {
      const change = requireChange(args)
      const store = optionalStore(args)
      const cwd = await sessionCwd(ctx, exec)
      const git = settings?.worktree?.enabled !== false && isGitRepository(cwd)
      const mainRoot = mainWorktreeRoot(cwd) ?? cwd
      // A started apply resyncs from the recorded state: the planning copy may
      // already be gone from main, so nothing below may read the change directory.
      const started = git ? startedApplyState(mainRoot, store, change) : undefined
      const sealed = started === undefined
        ? await assertDraftReviewReady(
          ctx,
          settings,
          cwd,
          change,
          store,
          exec.signal,
          { skipApplyLocks: git, constructSeal: git },
        )
        : undefined
      let worktree
      let storeLock = { locks: [], created: [] }
      try {
        if (git) {
          const legacy = inspectApplyLocks({
            cwd,
            resolvedRoot: mainRoot,
            store,
            change,
            changeRoot: join(mainRoot, 'openspec', 'changes', change),
          })
          const blocker = applyLockBlocker(legacy)
          if (blocker !== undefined) throw applyLockBlockedError(blocker)
          if (store !== undefined) {
            // A started resync never loaded the change context, so the store
            // root comes from the registry rather than the change directory.
            const storeRoot = sealed === undefined
              ? await resolveStoreRoot(ctx, settings, cwd, store, exec.signal)
              : sealed.context.rootPath
            storeLock = acquireStoreApplyLock({
              cwd,
              resolvedRoot: storeRoot,
              implementationRoot: mainRoot,
              store,
              change,
              changeRoot: sealed?.context.changeRoot ?? join(storeRoot, 'openspec', 'changes', change),
            })
          }
          worktree = await createOrReuseApplyWorktree(ctx, {
            mainRoot,
            store,
            change,
            sealCommit: sealed?.applyBaseCommit ?? started?.baseCommit ?? gitCommit(cwd),
            agent: exec.agent,
            signal: exec.signal,
            prepareEnvironment: existsSync(join(mainRoot, 'scripts', 'bootstrap.sh')) ? prepareApplyWorktree : undefined,
          })
          removeCache(cacheKey(cwd, change, store))
        }
      } catch (error) {
        releaseApplyLocks(sealed?.created ?? [])
        releaseStoreLocks(storeLock.created)
        throw error
      }
      let entry
      const applyCwd = worktree?.worktree ?? cwd
      try {
        entry = await loadApplyState(ctx, settings, applyCwd, change, store, exec.signal)
      } catch (error) {
        releaseApplyLocks(sealed?.created ?? [])
        releaseStoreLocks(storeLock.created)
        throw error
      }
      const projected = projectApply(entry)
      const warnings = sealed?.warnings ?? []
      let result = projected
      if (worktree !== undefined) {
        const mainRoot = worktree.mainRoot
        const source = projected.root?.source ?? ''
        result = {
          ...projected,
          root: { path: mainRoot, source },
          worktree: {
            path: relative(mainRoot, worktree.worktree).split('\\').join('/'),
            branch: worktree.branch,
            base: worktree.baseCommit,
            mainRoot,
          },
        }
      }
      if (warnings.length > 0) {
        result = { ...result, warnings: [...(result.warnings ?? []), ...warnings] }
      }
      return result
    },
  }))
}

/**
 * Register `openspec_mark_task_done`.
 * @param ctx - host context.
 * @param settings - resolved plugin settings.
 * @returns nothing.
 */
export function registerMarkTaskDoneTool(ctx, settings) {
  ctx.effect(() => ctx.tools.register({
    name: 'openspec_mark_task_done',
    description: 'Mark one or more tasks complete in the change tracking file and return one result per task plus updated progress and the next pending task. Pass every task finished since the last call in taskIds; do not edit tasks.md by hand and do not re-run openspec_apply_next between calls. A batch is written only when every id is found, so one wrong id changes nothing. The change must use the built-in spec-driven schema.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['change', 'taskIds'],
      properties: {
        change: {
          type: 'string',
          description: 'Change name, exactly as the list action reports it.',
        },
        taskIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Task ids to mark done in this call, in the order they were finished: numeric ids such as 2.3, or #N for a task without a numeric prefix. A single task is a one-element array; duplicates are ignored.',
        },
        sourcePath: {
          type: 'string',
          description: 'Optional exact file returned by openspec_apply_next for one of the ids, relative to root.path; it pins that task to its line before writing.',
        },
        line: {
          type: 'number',
          description: 'Optional exact 1-based line returned by openspec_apply_next for the same task; use it with sourcePath.',
        },
        store: {
          type: 'string',
          description: 'Registered store id.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['change', 'results', 'state', 'progress'],
        properties: {
          change: { type: 'string' },
          results: {
            type: 'array',
            description: 'One entry per distinct task, in input order.',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'status'],
              properties: {
                id: { type: 'string', description: 'The task id this entry answers.' },
                status: {
                  type: 'string',
                  enum: ['flipped', 'already-done'],
                  description: 'flipped means this call changed the checkbox; already-done means it was already complete.',
                },
              },
            },
          },
          state: MARK_STATE_SCHEMA,
          progress: PROGRESS_SCHEMA,
          next: NEXT_SCHEMA,
        },
      },
      render: renderJson,
    },
    async execute(args, exec) {
      const change = requireChange(args)
      const taskIds = requireTaskIds(args)
      const store = optionalStore(args)
      const hint = {
        sourcePath: optionalSourcePath(args),
        line: optionalLine(args),
      }
      const sessionDir = await sessionCwd(ctx, exec)
      const cwd = applyWorktreeFor(sessionDir, store, change) ?? sessionDir
      let entry = await ensureEntry(ctx, settings, cwd, change, store, exec.signal)
      let resolved = resolveMarks(entry, taskIds, {
        ...hint,
        sourcePath: resolveSourcePath(hint.sourcePath, entry.projectRoot),
      })
      if (resolved.missing.length > 0) {
        // The cache was fresh, so a miss is either a wrong id or a file that
        // changed without the fingerprint noticing (a new file, for example).
        // Refresh once before declaring any id unknown.
        entry = await loadApplyState(ctx, settings, cwd, change, store, exec.signal)
        resolved = resolveMarks(entry, taskIds, {
          ...hint,
          sourcePath: resolveSourcePath(hint.sourcePath, entry.projectRoot),
        })
      }
      if (resolved.missing.length > 0) {
        throw taskNotFound(
          change,
          resolved.missing,
          entry,
          entry.payload.state === 'blocked',
          taskIds.length > 1,
        )
      }
      const committed = commitMarks(entry, resolved.plans)
      if (committed.interrupted !== undefined) {
        throw markInterrupted(change, committed.interrupted, committed.results)
      }
      return projectMark(entry, committed)
    },
  }))
}

/**
 * Resolve a relative source path against the cached project root.
 * @param value - caller's path, or undefined.
 * @param root - cached project root.
 * @returns an absolute path when possible, otherwise the input.
 */
function resolveSourcePath(value, root) {
  if (typeof value !== 'string' || value === '' || isAbsolute(value) || root === '') return value
  return resolve(root, value)
}
