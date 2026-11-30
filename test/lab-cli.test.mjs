import test from 'node:test'
import assert from 'node:assert/strict'
import { firstPositional, instanceState, keepIsValueFor, main, parseCommand, parseOptions } from '../scripts/lab/cli.mjs'
import { redactState } from '../scripts/lab/core/redact.mjs'

const labContext = {
  run: { dir: '/runs/1', home: '/runs/1/home', agentsHome: '/runs/1/agents' },
  dsh: { bin: '/cache/dsh/bin/dsh' },
  env: { PLAYWRIGHT_BROWSERS_PATH: '/pw' },
}
const tarball = { tarball: '/tmp/fixture.tgz', name: 'fixture', version: '0.0.0', sha512: 'fixture', dirty: undefined, head: undefined }
const openWeb = {
  url: 'http://127.0.0.1:3210/?token=startup-abc',
  base: 'http://127.0.0.1:3210',
  logPath: '/runs/1/artifacts/web.log',
  cookie: 'session=abc',
  process: { child: { pid: 4242 } },
}

test('the web instance state keeps the origin and log path, not the startup URL', () => {
  const state = instanceState({ name: 'poc', mode: 'web', lab: labContext, tarball, web: openWeb })
  assert.deepEqual(state.web, { base: 'http://127.0.0.1:3210', logPath: '/runs/1/artifacts/web.log' })
  assert.equal(state.pid, 4242)
  assert.equal('url' in state, false)
  const persisted = `${JSON.stringify(redactState(state), null, 2)}\n`
  assert.equal(persisted.includes('startup-abc'), false)
  assert.equal(persisted.includes('session=abc'), false)
  assert.match(persisted, /"base": "http:\/\/127\.0\.0\.1:3210"/u)
  assert.match(persisted, /"logPath": "\/runs\/1\/artifacts\/web\.log"/u)
  assert.equal(state.env.LAB_MOCK_KEY, 'lab-mock-key', 'the mock fixture key still reaches exec')
})

test('a headless instance state carries no web entry and no pid', () => {
  const state = instanceState({ name: 'poc', mode: 'headless', lab: labContext, tarball })
  assert.equal('web' in state, false)
  assert.equal('pid' in state, false)
  assert.equal(state.runDir, '/runs/1')
})

test('the CLI parser keeps flags and positional arguments separate', () => {
  const { flags, positional } = parseOptions(['--name', 'poc', '--mock-only', '--', 'a task'])
  assert.equal(flags.name, 'poc')
  assert.equal(flags['mock-only'], true)
  assert.deepEqual(positional, ['a task'])
})

test('a boolean switch never takes the value after it', () => {
  const parsed = parseOptions(['--offline', 'test/lab/install-smoke.scenario.mjs'])
  assert.equal(parsed.flags.offline, true)
  assert.deepEqual(parsed.positional, ['test/lab/install-smoke.scenario.mjs'])
  for (const name of ['fresh-dsh', 'mock-only', 'include-real-model', 'cleanup', 'all']) {
    const { flags, positional } = parseOptions([`--${name}`, 'a', `--${name}`])
    assert.equal(flags[name], true, name)
    assert.deepEqual(positional, ['a'], name)
  }
  const unknown = parseOptions(['--not-a-flag', 'run'])
  assert.equal(unknown.flags['not-a-flag'], true)
  assert.deepEqual(unknown.positional, ['run'])
})

test('value flags still consume the token after them', () => {
  const { flags, positional } = parseOptions([
    '--plugin', 'pkg.tgz', '--name', 'poc', '--mode', 'headless', '--offline', '--', 'a task',
  ])
  assert.deepEqual(flags, { plugin: 'pkg.tgz', name: 'poc', mode: 'headless', offline: true })
  assert.deepEqual(positional, ['a task'])
})

test('only cache prune reads --keep as a value', () => {
  assert.equal(keepIsValueFor('cache', 'prune'), true)
  assert.equal(keepIsValueFor('cache', 'list'), false)
  assert.equal(keepIsValueFor('cache', undefined), false)
  assert.equal(keepIsValueFor('test', 'prune'), false)
  const valued = parseCommand(['cache', 'prune', '--keep', 'a,b'])
  assert.equal(valued.flags.keep, 'a,b')
  assert.deepEqual(valued.positional, ['prune'])
  const listed = parseCommand(['cache', 'list', '--keep', 'a'])
  assert.equal(listed.flags.keep, true)
  assert.deepEqual(listed.positional, ['list', 'a'])
  const tested = parseCommand(['test', '--keep', 'a'])
  assert.equal(tested.flags.keep, true)
  assert.deepEqual(tested.positional, ['a'])
  const defaulted = parseOptions(['run', '--keep', 'a'])
  assert.equal(defaulted.flags.keep, true)
  assert.deepEqual(defaulted.positional, ['run', 'a'])
  const reordered = parseCommand(['cache', '--keep', 'a,b', 'prune'])
  assert.equal(reordered.flags.keep, 'a,b')
  assert.deepEqual(reordered.positional, ['prune'])
  assert.equal(firstPositional(['--name', 'poc', '--offline', 'x']), 'x')
  assert.equal(firstPositional(['--keep', 'a,b', 'prune'], { keepIsValue: true }), 'prune')
  assert.equal(firstPositional(['--keep', 'a,b', 'prune']), 'a,b')
})

test('the CLI help exits successfully', async () => {
  assert.equal(await main(['--help']), 0)
})

test('an unknown command is rejected', async () => {
  await assert.rejects(main(['nope']), /unknown command/)
})
