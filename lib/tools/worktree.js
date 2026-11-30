/**
 * Apply worktree recovery tool.
 *
 * @module dsh-openspec-flow/tools/worktree
 */

import { gitCommonDir } from '../review/store.js'
import { projectPath } from '../state.js'
import { recoverLock } from '../worktree/lock.js'
import { landApplyWorktree, removeApplyWorktree } from '../worktree/land.js'
import { mainWorktreeRoot } from '../worktree/state.js'
import { ROOT_SCHEMA, optionalStore, renderJson, sessionCwd, tryResolveToolRoot } from './shared.js'

/**
 * Register `openspec_apply_worktree`.
 * @param ctx - host context.
 * @returns nothing.
 */
export function registerApplyWorktreeTool(ctx, settings) {
  ctx.effect(() => ctx.tools.register({
    name: 'openspec_apply_worktree',
    description: 'Land an apply worktree and archive it, then remove the worktree and its local branch while keeping the archived state and manifest; remove an archived plugin checkout; or recover a dead lifecycle/change lock. A land result reports the cleanup outcome, and a later land retries an incomplete cleanup. Inspect state and lock health with openspec_inspect action="worktree" first.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['recover', 'land', 'remove'],
          description: 'recover, land or remove.',
        },
        change: {
          type: 'string',
          description: 'Change name; required for the change lock scope.',
        },
        store: {
          type: 'string',
          description: 'Registered store id.',
        },
        scope: {
          type: 'string',
          enum: ['lifecycle', 'change'],
          description: 'Lock scope to recover.',
        },
        expectedOwner: {
          type: 'string',
          description: 'Owner token observed in the lock; recovery refuses a different owner.',
        },
        approvedBy: {
          type: 'string',
          enum: ['user'],
          description: 'Land requires user approval; abandon requires it too.',
        },
        abandon: {
          type: 'boolean',
          description: 'Remove an active checkout with user approval and a reason.',
        },
        reason: { type: 'string', description: 'Reason for abandoning an active checkout.' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          recovered: { type: 'boolean' },
          scope: { type: 'string' },
          change: { type: 'string' },
          landCommit: { type: 'string', description: 'Commit that carries the landed implementation.' },
          mergeCommit: { type: 'string', description: 'Deprecated alias for landCommit.' },
          archiveCommit: { type: 'string' },
          manifest: { type: 'string', description: 'Landed manifest path relative to root.path; absolute when outside it.' },
          removed: { type: 'boolean' },
          path: { type: 'string', description: 'Removed checkout path relative to root.path; absolute when outside it.' },
          branch: { type: 'string' },
          cleanup: {
            type: 'object',
            additionalProperties: false,
            required: ['complete', 'worktreeRemoved', 'branchRemoved'],
            properties: {
              complete: { type: 'boolean' },
              worktreeRemoved: { type: 'boolean' },
              branchRemoved: { type: 'boolean' },
              error: { type: 'string' },
            },
          },
          store: { type: 'string' },
          applyReviewId: { type: 'string' },
          reviewRecordHash: { type: 'string' },
          worktree: { type: 'string', description: 'Landed worktree path relative to root.path; absolute when outside it.' },
          featureHead: { type: 'string' },
          featureTree: { type: 'string' },
          mainHead: { type: 'string' },
          approvedBy: { type: 'string' },
          landedAt: { type: 'string' },
          root: ROOT_SCHEMA,
        },
      },
      render: renderJson,
    },
    async execute(args, exec) {
      const action = args?.action
      const cwd = await sessionCwd(ctx, exec)
      const store = optionalStore(args)
      if (action === 'land' || action === 'remove') {
        const change = typeof args?.change === 'string' && args.change.trim() !== ''
          ? args.change.trim()
          : undefined
        if (change === undefined) throw new Error(`${action} requires a non-empty change`)
        // Resolve before the action: land removes the worktree the session may
        // still sit in, and the reported paths sit beside the main checkout. A
        // failed resolution keeps the action runnable and the paths absolute.
        const { root } = await tryResolveToolRoot(ctx, settings, mainWorktreeRoot(cwd) ?? cwd, store, exec.signal)
        const result = action === 'land'
          ? await landApplyWorktree(ctx, settings, {
            cwd, change, store, approvedBy: args?.approvedBy, signal: exec.signal,
          })
          : await removeApplyWorktree(ctx, settings, {
            cwd, change, store, abandon: args?.abandon === true,
            reason: args?.reason, approvedBy: args?.approvedBy,
          })
        return projectWorktreeResult(result, root)
      }
      if (action !== 'recover') {
        throw new Error(`Unsupported action '${String(action)}'; use recover, land or remove.`)
      }
      const common = gitCommonDir(cwd)
      if (common === undefined) throw new Error('apply worktree recovery is unavailable outside a git repository')
      const change = typeof args?.change === 'string' && args.change.trim() !== '' ? args.change.trim() : undefined
      const scope = args?.scope
      const expectedOwner = args?.expectedOwner
      return recoverLock(common, scope, { store, change, expectedOwner })
    },
  }))
}

/**
 * Project a land or remove result against the resolved root.
 *
 * Every reported path that falls under the root becomes relative to it; a path
 * outside the root stays absolute. When no root is resolved the result keeps
 * its absolute paths and carries no root.
 *
 * @param result - the land or remove payload.
 * @param root - the resolved root, or undefined.
 * @returns the projected payload.
 */
function projectWorktreeResult(result, root) {
  const base = root === undefined ? '' : root.path
  const projected = { ...result }
  for (const key of ['manifest', 'path', 'worktree']) {
    if (typeof projected[key] === 'string') projected[key] = projectPath(base, projected[key])
  }
  return root === undefined ? projected : { ...projected, root }
}
