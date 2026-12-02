/**
 * The scoped OpenSpec flow policy.
 *
 * The policy is one agent-scoped system prompt section. It is registered only
 * through an agent's own context, so agents in projects without an OpenSpec
 * root never see it. The section text is evaluated at every assembly and
 * returns an empty string outside an OpenSpec project; the system prompt
 * registry drops empty sections, so a directory change needs no re-registration.
 *
 * This module imports nothing from `@deepseek-ai/*`: a linked bundle must not
 * depend on bare-specifier resolution inside the profile.
 *
 * @module dsh-openspec-flow/policy
 */

import { statSync } from 'node:fs'
import { join } from 'node:path'

/** Section name; the only one this plugin registers. */
export const POLICY_SECTION = 'openspec-flow:policy'

/** Rule text contributed to an OpenSpec-project agent's system prompt. */
export const POLICY_TEXT = `## OpenSpec flow (this project)

This project uses OpenSpec. Drive every workflow step through the plugin's \`openspec_*\` tools. If a core tool is unavailable, report the missing tool and stop. \`openspec_init\`, \`openspec_store_list\` and \`openspec_schemas\` are management tools: they appear only after the user runs \`/opsx-admin\`, so ask the user for that command instead of reporting them missing.

1. Clarify the request and its scope before proposing. Do not create a change while the requirements are ambiguous.
2. Before creating a change, state its kebab-case name, the artifacts it will produce, and the code it will affect, then wait for the user's explicit confirmation. Create it with \`openspec_new_change\`, never by hand.
3. Read each artifact instruction with \`openspec_inspect\` (\`action: "instructions"\`) before writing proposal, specs, design or tasks, then run \`openspec_inspect\` with \`action: "validate"\` and stop. Do not edit implementation code until the user starts apply.
4. Before apply, run the review of the pipeline.beforeApply entry (default draft): \`openspec_review\` with \`action: "start"\` and \`review: "draft"\`. \`start\` is the first round only; a later round uses \`action: "resume"\` and \`review: "draft"\` without an intent. With \`reviewers: 0\`, read the returned brief and submit \`action: "self-report"\` with \`review: "draft"\`; with \`reviewers: 1\`, call \`action: "wait"\` with \`review: "draft"\`, end the turn when it returns \`waiting\`, and do not self-report; the reviewer submit or the deadline wakeup resumes you. Fix every blocker and finish the review before calling \`openspec_apply_next\`. Every draft round is reported by the plugin card: do not restate findings, evidence, impact, rules, failure paths, suggestions, residual risks, scope or notes; write one short note only for information the report cannot express and the user must know. The draft object is the change artifacts, not a commit or a git tree. Do not edit the change artifacts while a draft round is open: a changed object version gives the reviewer one watch notice and an optional blocked submit, and \`resume\` archives the blocked attempt as a revision and refreshes the same round without advancing the round number; the archived brief and hashes stay readable. A reviewer must not require an edit to another change's artifacts, or to a change whose draft round has no report; record such a concern in \`outOfScope\`. In a git worktree apply the plugin seals the draft on the change's apply branch at the first apply and keeps it off main; the change directory and the plugin-written \`openspec/.gitignore\` stay uncommitted, and apply refuses genuine dirt outside them and other changes' directories. In a project with the worktree disabled, commit the change directory and that ignore file before the first apply; \`HEAD\` is the base and a mixed commit is refused. Several changes may hold draft reviews at the same time. A git worktree apply uses its per-change lock, so different changes may apply concurrently; a store-backed change also takes the store-domain apply lock, and the compatibility path keeps the project-level lock. A paused change's lock is released only by the user, on request. Inspect lifecycle/change locks with \`openspec_inspect\` action="worktree" and recover a dead one with \`openspec_apply_worktree\` action="recover". The plugin builds the worktree seal from the change directory and that ignore file only; a worktree-disabled seal stages only those paths. openspec_apply_next gates on pipeline.beforeApply. A beforeApply review can be resumed until apply starts; after that it is frozen.
5. Apply with \`openspec_apply_next\` once, then mark every finished task with \`openspec_mark_task_done\`, passing all their ids in \`taskIds\`. Do not re-run \`openspec_apply_next\` between tasks. In a git project apply runs in the returned plugin worktree; implementation writes go to that session directory, while \`list\`, \`status\`, \`show\`, \`instructions\` and \`context\` stay main-worktree reads. Different changes have independent change locks and may apply concurrently.
6. Before archive, commit the implementation in the worktree and run the review of the pipeline.beforeArchive entry (default apply): \`openspec_review\` with \`action: "start"\`, \`review: "apply"\` and the worktree path when one exists. \`start\` is the first round; a later round uses \`action: "resume"\`, \`review: "apply"\` and the same worktree path. With \`reviewers: 0\`, read the returned brief and submit \`action: "self-report"\` with \`review: "apply"\`; with \`reviewers: 1\`, call \`action: "wait"\` with \`review: "apply"\`, end the turn when it returns \`waiting\`, and do not self-report; the reviewer submit or the deadline wakeup resumes you. Commit every round before the review. A plan change during apply needs the user's written approval, recorded with \`openspec_review\` (\`action: "waive"\`, \`scope: "plan-change"\`) before editing; \`files\` are relative to the change directory (for example \`["proposal.md","tasks.md"]\`), and absolute and project-relative forms under the change directory are accepted, while a path that escapes the change directory or names another change is refused. Apply review then reviews the changed planning artifacts. Fix every blocker. A reviewer must not require changes to another change's artifacts or to a change whose draft round has no report; record such a concern in \`outOfScope\`. Every apply round is reported by the plugin card: do not restate findings, evidence, impact, rules, failure paths, suggestions, residual risks, scope or notes; write one short note only for information the report cannot express and the user must know. Another change's uncommitted planning files do not count as a dirty tree. The project apply lock lives in the worktree git directory or \`openspec/.review/\`; a store change also locks its store domain, and a lock whose change or implementation root is gone is stale. A store change applied from another project is refused until the first project archives. Git worktree apply replaces the implementation-domain project lock with the per-change change lock. The apply object is the committed git tree; a project without git has no apply review. When land refuses a worktree behind main, it records a rebase marker on the apply review; after rebasing and retesting, resume the apply review to open an extra round (\`E1\`, \`E2\`) that does not consume a normal round number, and land only after the extra round is ready.
7. Before reporting completion, run \`openspec_inspect\` with \`action: "validate"\` and the project's test suite, and report their results.
8. Archive only when the user explicitly asks. A plugin-created worktree change is finished by \`openspec_apply_worktree action=land\`, which fast-forwards main, archives and commits in one lifecycle section; \`openspec_archive\` refuses that state. A non-worktree change uses \`openspec_archive\`. When the change enables the pipeline.beforeArchive entry and the project has git, archive only after that review is ready; a disabled or unavailable beforeArchive entry does not hold archive. A finished apply is not a request to archive. A successful archive releases this change's apply locks; while another change holds one, archive is refused.
9. The plugin's workflow skills come from its skill provider; do not copy them into \`.dsh/skills/\`. \`openspec_init\` only creates the OpenSpec project structure. Run it only when the user asks, and only after \`/opsx-admin\` opens the management block.
10. Main specs are updated only by \`openspec_archive\`. There is no sync-only flow: do not edit \`openspec/specs/\` by hand, and do not load or follow a stale \`openspec-sync-specs\` skill. If the user asks to update main specs without archiving, say the flow is unsupported and offer to archive once the change is complete.`

/** Agents this module already attached, so both attachment paths are idempotent. */
const ATTACHED = new WeakSet()

/**
 * Directories known to hold an OpenSpec root; the key is the absolute
 * directory, the value the identity of the `openspec/` entry it was probed
 * with.
 *
 * Only positive results are kept. A negative result is re-probed on the next
 * assembly, because `openspec_init` or a branch switch can add an `openspec/`
 * root to a directory that was probed earlier in the same process.
 */
const PROJECT_CACHE = new Map()

/**
 * Read the identity of a directory's `openspec/` entry.
 *
 * One `statSync` answers both questions the cache needs: whether the entry is
 * still a directory, and whether it is the same directory the cached entry was
 * recorded from. Deleting the root, or replacing it with a file or a new
 * directory, therefore changes or drops the signature and forces a re-probe.
 * A single stat per assembly is the accepted cost of a correct hit; the cache
 * never adds a second probe chain to the hot path.
 *
 * @param cwd - absolute working directory.
 * @returns the signature, or undefined when the directory has no `openspec/`
 * root.
 */
function openspecSignature(cwd) {
  try {
    const stat = statSync(join(cwd, 'openspec'))
    return stat.isDirectory() ? `${stat.mtimeMs}:${stat.ino}` : undefined
  } catch {
    // A missing entry, a path component that is a file, and a directory this
    // process cannot read all mean the same thing here: no OpenSpec root.
    return undefined
  }
}

/**
 * Report whether a directory contains an OpenSpec root.
 * @param cwd - absolute working directory, or undefined.
 * @returns true when `<cwd>/openspec` is a directory.
 */
export function isOpenSpecProject(cwd) {
  if (typeof cwd !== 'string' || cwd === '') return false
  const signature = openspecSignature(cwd)
  if (signature === undefined) {
    PROJECT_CACHE.delete(cwd)
    return false
  }
  if (PROJECT_CACHE.get(cwd) !== signature) PROJECT_CACHE.set(cwd, signature)
  return true
}

/**
 * Read an agent's committed working directory.
 * @param ctx - host context with the workingDirectory service.
 * @param agent - live agent whose session owns the directory.
 * @returns the absolute directory, or undefined when unavailable.
 */
function agentCwd(ctx, agent) {
  try {
    const directory = ctx.workingDirectory.get(agent.session)
    return typeof directory === 'string' && directory !== '' ? directory : undefined
  } catch {
    return undefined
  }
}

/**
 * Attach the policy section to one agent.
 *
 * The agent is captured in the section's text closure because the prompt
 * assembly context carries no agent identity. A second call for the same agent
 * is a no-op.
 *
 * @param ctx - host context carrying workingDirectory and the logger.
 * @param agent - live agent to attach to.
 * @returns nothing.
 */
export function attachPolicy(ctx, agent) {
  if (agent === undefined || agent === null) return
  if (ATTACHED.has(agent)) return
  const agentContext = agent.ctx
  const systemPrompt = agentContext?.systemPrompt ?? agentContext?.get?.('systemPrompt')
  if (
    agentContext === undefined
    || systemPrompt === undefined
    || typeof systemPrompt.section !== 'function'
  ) {
    ctx.logger?.warn?.(
      'openspec-flow: agent.ctx.systemPrompt is unavailable, so the flow policy is not attached.',
    )
    return
  }
  ATTACHED.add(agent)
  ctx.effect(() => {
    try {
      return systemPrompt.section({
        name: POLICY_SECTION,
        order: systemPrompt.getSectionOrder('PLAN_POLICY'),
        text: () => (isOpenSpecProject(agentCwd(ctx, agent)) ? POLICY_TEXT : ''),
      })
    } catch (error) {
      // A live reload can meet a section left by the previous plugin instance.
      // The section is agent-scoped, so it is not disposed with the old plugin;
      // keep the new instance active and report the stale section instead of
      // failing the whole plugin.
      ctx.logger?.warn?.(
        `openspec-flow: the flow policy could not attach to an existing agent: ${error instanceof Error ? error.message : String(error)}`,
      )
      return () => {}
    }
  })
}

/**
 * Register the policy for new and already-live agents.
 *
 * A deployment without the agents service still receives new agents through
 * `agent/created`; the sweep is skipped.
 *
 * @param ctx - host context carrying systemPrompt and optionally agents.
 * @returns nothing; every registration is owned by the calling effect scope.
 */
export function registerPolicy(ctx) {
  const systemPrompt = ctx.systemPrompt ?? ctx.get?.('systemPrompt')
  if (systemPrompt === undefined || typeof systemPrompt.section !== 'function') {
    ctx.logger?.warn?.(
      'openspec-flow: ctx.systemPrompt is unavailable, so the flow policy is not registered.',
    )
    return
  }
  ctx.effect(() => ctx.on('agent/created', (payload) => {
    attachPolicy(ctx, payload?.agent)
  }))
  const agents = ctx.agents ?? ctx.get?.('agents')
  if (agents !== undefined && typeof agents.list === 'function') {
    for (const agent of agents.list()) attachPolicy(ctx, agent)
  }
}
