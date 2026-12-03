import assert from 'node:assert/strict'
import { cpSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'
import { resolveBundledCli } from '../lib/openspec.js'
import { registerReviewerTool } from '../lib/review/reviewer-tool.js'
import { assertBuiltinSchema, assertCreatedChangeSchema, assertNewChangeSchema } from '../lib/schema.js'
import { createFakeContext } from './fake-context.mjs'
import { CLI_COMMAND } from './cli-command.mjs'
import {
  CHANGE, call, cleanupFixtures, fixture, gitFixture, passDraft, report, setup,
} from './review-fixtures.mjs'

test.after(cleanupFixtures)

/** The change names this repository tracks in its own archive. */
const INTERNAL_CHANGE = new RegExp(
  `\\b(?:${readdirSync(fileURLToPath(new URL('../openspec/changes/archive/', import.meta.url)))
    .map((entry) => entry.replace(/^\d{4}-\d{2}-\d{2}-/u, ''))
    .join('|')})\\b`,
)

/**
 * Run a call that must fail and return its message.
 * @param pending - the failing call.
 * @returns the error message.
 */
async function rejection(pending) {
  try {
    await pending
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  assert.fail('the call must fail')
}

/** The built-in schema directory the bundled CLI resolves. */
const BUILTIN_SCHEMA_DIR = join(dirname(resolveBundledCli()), '..', 'schemas', 'spec-driven')

/**
 * Add a resolvable schema directory so the CLI accepts the selection.
 * @param root - project root.
 * @param name - schema directory name.
 */
function addSchema(root, name) {
  mkdirSync(join(root, 'openspec', 'schemas'), { recursive: true })
  cpSync(BUILTIN_SCHEMA_DIR, join(root, 'openspec', 'schemas', name), { recursive: true })
}

/**
 * Parameters the tool-surface requirement excepts from the uniformity rule. The
 * requirement names them as exceptions rather than deriving them from a value or
 * meaning difference, so each tool states what it accepts in its own words.
 */
const PER_TOOL_PARAMETERS = new Set(['action', 'scope', 'name', 'reason', 'approvedBy'])

/**
 * Collect every description in a JSON Schema fragment.
 * @param node - schema node.
 * @param path - location used in a failure message.
 * @param out - collector.
 * @returns the collected descriptions.
 */
function collect(node, path, out = []) {
  if (node === null || typeof node !== 'object') return out
  if (typeof node.description === 'string') out.push({ path, text: node.description })
  for (const [key, value] of Object.entries(node)) {
    if (key === 'description') continue
    if (Array.isArray(value)) {
      value.forEach((item, index) => collect(item, `${path}.${key}[${index}]`, out))
    } else if (value !== null && typeof value === 'object') {
      collect(value, `${path}.${key}`, out)
    }
  }
  return out
}

test('no tool description names the CLI', () => {
  const fake = createFakeContext({ cwd: process.cwd() })
  apply(fake.ctx, { timeoutMs: 30_000 })
  assert.ok(fake.tools.size > 0, 'the plugin registers tools')

  for (const [name, tool] of fake.tools) {
    const entries = [{ path: name, text: tool.description }]
    entries.push(...collect(tool.parameters, `${name}.parameters`))
    entries.push(...collect(tool.output, `${name}.output`))
    for (const entry of entries) {
      assert.doesNotMatch(entry.text, /\bCLI\b/i, `${entry.path} must not mention the CLI`)
      assert.doesNotMatch(entry.text, /\bopsx\b/i, `${entry.path} must not name an alias command`)
    }
  }
})

test('shared parameter descriptions are uniform', () => {
  const fake = createFakeContext({ cwd: process.cwd() })
  apply(fake.ctx, { timeoutMs: 30_000, reviews: { draft: { enabled: true }, apply: { enabled: true } } })
  registerReviewerTool(fake.ctx)

  // Collect every parameter name exposed by more than one tool. The walk is
  // derived rather than named so a new tool cannot join with a divergent
  // description, and the per-tool set below comes from the tool-surface
  // requirement, which scopes uniformity to parameters that keep one meaning.
  const exposed = new Map()
  for (const [name, tool] of fake.tools) {
    for (const [param, schema] of Object.entries(tool.parameters?.properties ?? {})) {
      if (!exposed.has(param)) exposed.set(param, new Map())
      exposed.get(param).set(name, schema.description)
    }
  }

  const shared = [...exposed].filter(([param, tools]) => tools.size > 1 && !PER_TOOL_PARAMETERS.has(param))
  const names = shared.map(([param]) => param)
  assert.ok(names.includes('change'), 'change is a shared parameter')
  assert.ok(names.includes('store'), 'store is a shared parameter')

  for (const [param, tools] of shared) {
    const [[firstTool, firstDescription]] = tools
    for (const [toolName, description] of tools) {
      assert.equal(typeof description, 'string', `${toolName}.parameters.${param} has no description`)
      assert.notEqual(description.trim(), '', `${toolName}.parameters.${param} has an empty description`)
      assert.equal(description, firstDescription, `${toolName}.parameters.${param} differs from ${firstTool}.parameters.${param}`)
    }
  }

  assert.equal(exposed.get('store').values().next().value, 'Registered store id.')
  assert.equal(exposed.get('change').values().next().value, 'Change name.')

  // The requirement excepts these names from uniformity but still requires a
  // description of its own on each tool, so the exclusions are guarded too: a
  // name must stay in use, describe itself everywhere it is declared, and keep
  // more than one wording so the list cannot quietly absorb a name that agreed
  // everywhere and hide a drift behind the filter above.
  for (const param of PER_TOOL_PARAMETERS) {
    const tools = exposed.get(param)
    assert.ok(tools !== undefined, `the tool surface still declares ${param}`)
    for (const [toolName, description] of tools) {
      assert.equal(typeof description, 'string', `${toolName}.parameters.${param} has no description`)
      assert.notEqual(description.trim(), '', `${toolName}.parameters.${param} has an empty description`)
    }
    assert.ok(
      new Set(tools.values()).size > 1,
      `${param} is described per tool rather than with one shared sentence`,
    )
  }
})

test('no schema description repeats store usage guidance', () => {
  const fake = createFakeContext({ cwd: process.cwd() })
  apply(fake.ctx, { timeoutMs: 30_000, reviews: { draft: { enabled: true }, apply: { enabled: true } } })
  registerReviewerTool(fake.ctx)
  assert.ok(fake.tools.size > 0, 'the plugin registers tools')

  for (const [name, tool] of fake.tools) {
    const entries = [{ path: name, text: tool.description }]
    entries.push(...collect(tool.parameters, `${name}.parameters`))
    entries.push(...collect(tool.output, `${name}.output`))
    for (const entry of entries) {
      assert.doesNotMatch(entry.text, /Pass store/i, `${entry.path} must not repeat store usage`)
      assert.doesNotMatch(entry.text, /Use it before asking for a store id/i, `${entry.path} must not repeat store usage`)
    }
  }
})

test('review and worktree schemas declare extra round and cleanup fields', () => {
  const fake = createFakeContext({ cwd: process.cwd() })
  apply(fake.ctx, { timeoutMs: 30_000, reviews: { draft: { enabled: true }, apply: { enabled: true } } })
  const review = fake.tools.get('openspec_review')
  assert.ok(review, 'openspec_review is registered')
  const round = review.parameters.properties.round
  assert.ok(Array.isArray(round.anyOf), 'round accepts a number or a token')
  assert.deepEqual(round.anyOf.map((entry) => entry.type), ['integer', 'string'])
  assert.ok('roundToken' in review.output.schema.properties, 'the result declares roundToken')
  assert.ok('extraRounds' in review.output.schema.properties, 'the result declares extraRounds')
  assert.ok('revisions' in review.output.schema.properties, 'the result declares revisions')
  const worktree = fake.tools.get('openspec_apply_worktree')
  assert.match(worktree.description, /cleanup/, 'the land description names the cleanup')
  assert.ok('landCommit' in worktree.output.schema.properties, 'the land result declares landCommit')
  assert.ok('mergeCommit' in worktree.output.schema.properties, 'the land result keeps the legacy alias')
  const cleanup = worktree.output.schema.properties.cleanup
  assert.ok(cleanup, 'the land result declares cleanup')
  assert.deepEqual(cleanup.required, ['complete', 'worktreeRemoved', 'branchRemoved'])
})

test('every action description names each accepted action', () => {
  const fake = createFakeContext({ cwd: process.cwd() })
  apply(fake.ctx, { timeoutMs: 30_000, reviews: { draft: { enabled: true }, apply: { enabled: true } } })
  registerReviewerTool(fake.ctx)

  // The requirement excepts action from uniformity, so the guard here is that
  // each tool names the values its own enum accepts.
  const checked = []
  for (const [name, tool] of fake.tools) {
    const action = tool.parameters?.properties?.action
    if (action === undefined) continue
    assert.ok(Array.isArray(action.enum) && action.enum.length > 0, `${name}.parameters.action enumerates its values`)
    for (const value of action.enum) {
      assert.match(action.description, new RegExp(`\\b${value}\\b`), `${name}.parameters.action does not name ${value}`)
    }
    checked.push(name)
  }
  assert.deepEqual(
    checked.sort(),
    ['openspec_apply_worktree', 'openspec_inspect', 'openspec_review', 'openspec_reviewer'],
    'the action enum scan covers every tool that declares one',
  )

  // openspec_review keeps the strict sentence form, so no extra value can hide.
  const reviewAction = fake.tools.get('openspec_review').parameters.properties.action
  const rendered = `${reviewAction.enum.slice(0, -1).join(', ')} or ${reviewAction.enum.at(-1)}`
  assert.equal(
    reviewAction.description,
    `Review step to perform: ${rendered}.`,
    'the action description names every value and nothing the parameter does not accept',
  )
})

test('no tool description names an OpenSpec command', () => {
  const fake = createFakeContext({ cwd: process.cwd() })
  apply(fake.ctx, { timeoutMs: 30_000, reviews: { draft: { enabled: true }, apply: { enabled: true } } })
  assert.ok(fake.tools.has('openspec_review'), 'the review tool is registered for the scan')

  for (const [name, tool] of fake.tools) {
    const entries = [{ path: name, text: tool.description }]
    entries.push(...collect(tool.parameters, `${name}.parameters`))
    entries.push(...collect(tool.output, `${name}.output`))
    for (const entry of entries) {
      assert.doesNotMatch(entry.text, CLI_COMMAND, `${entry.path} must not name an OpenSpec command`)
    }
  }
})

test('tool errors name no CLI command and no internal change name', async () => {
  const { root, run } = gitFixture()
  const worktree = setup(root, undefined, { worktree: { enabled: true } })
  await passDraft(worktree, root, run)
  await call(worktree, 'openspec_review', { action: 'start', change: CHANGE, review: 'apply' })
  await call(worktree, 'openspec_review', {
    action: 'self-report', change: CHANGE, review: 'apply', report: report(),
  })
  const archiveError = await rejection(call(worktree, 'openspec_archive', { change: CHANGE }))

  const customRoot = fixture()
  addSchema(customRoot, 'custom')
  writeFileSync(
    join(customRoot, 'openspec', 'changes', CHANGE, '.openspec.yaml'),
    'schema: custom\ncreated: 2026-11-05\n',
  )
  const customError = await rejection(call(setup(customRoot), 'openspec_inspect', {
    action: 'status', change: CHANGE,
  }))

  const shadowRoot = fixture()
  addSchema(shadowRoot, 'spec-driven')
  const shadowError = await rejection(call(setup(shadowRoot), 'openspec_inspect', {
    action: 'status', change: CHANGE,
  }))

  // The two create-time rejections need the project schema they name, so they
  // are driven through the exported checks rather than a full create call.
  const configuredRoot = fixture()
  mkdirSync(join(configuredRoot, 'openspec'), { recursive: true })
  writeFileSync(join(configuredRoot, 'openspec', 'config.yaml'), 'schema: custom\n')
  const noRootError = await rejection(
    Promise.resolve().then(() => assertBuiltinSchema('spec-driven', '', CHANGE)),
  )
  const newChangeError = await rejection(Promise.resolve().then(() => assertNewChangeSchema(configuredRoot, CHANGE)))
  const createdSchemaError = await rejection(Promise.resolve().then(() => assertCreatedChangeSchema('custom', CHANGE)))

  for (const [label, message] of [
    ['archive', archiveError],
    ['custom schema', customError],
    ['shadowed schema', shadowError],
    ['configured schema', newChangeError],
    ['no project root', noRootError],
    ['created schema', createdSchemaError],
  ]) {
    assert.doesNotMatch(message, /\bCLI\b/i, `the ${label} error must not mention the CLI: ${message}`)
    assert.doesNotMatch(message, CLI_COMMAND, `the ${label} error must not name a command: ${message}`)
    assert.doesNotMatch(message, INTERNAL_CHANGE, `the ${label} error must not name an internal change: ${message}`)
  }
  assert.match(archiveError, /openspec_apply_worktree action=land/u, 'the archive error names land')
  assert.match(archiveError, /openspec_apply_worktree action=remove/u, 'the archive error names remove')
  assert.match(archiveError, /abandon=true/u, 'the archive error names the full abandon call')
  assert.match(archiveError, /ships with the plugin build/u, 'the archive error names the deployment dependency')
  assert.match(customError, /openspec_new_change/u, 'the custom-schema error names the create tool')
  assert.match(newChangeError, /openspec_new_change/u, 'the configured-schema error names the create tool')
  assert.match(createdSchemaError, /openspec_new_change/u, 'the created-schema error names the create tool')
  assert.match(shadowError, /Remove that schema directory/u, 'the shadowed-schema error names the fix')
  assert.match(noRootError, /the status payload carried no project root/u, 'the missing-root error states the fail-closed reason')
  assert.match(noRootError, /run this tool from a directory that holds the change/u, 'the missing-root error names a reachable action')
  assert.doesNotMatch(noRootError, /(?:repeat|retry|re-run|call) the status/iu, `the missing-root error must not send the caller back to the status call: ${noRootError}`)
})
