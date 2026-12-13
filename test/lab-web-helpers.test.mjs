import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertNoPageError,
  browserPresent,
  chooseWorkspace,
  confirmPageLoaded,
  dismissOnboarding,
  openSession,
  send,
  screenshot,
  SHELL_TIMEOUT_MS,
  waitForShell,
  watchPage,
} from '../scripts/lab/drivers/web.mjs'

/**
 * A page-shaped recorder for the helper sequence, without a browser.
 * @param options - which locators are absent and what a screenshot writes.
 * @returns `{ page, calls }`.
 */
function fakePage({ present = () => true, onScreenshot } = {}) {
  const calls = []
  const locator = (name, kind = 'page') => ({
    count: async () => (present(name, kind) ? 1 : 0),
    click: async () => calls.push(`click:${name}`),
    fill: async (value) => calls.push(`fill:${value}`),
    press: async (key) => calls.push(`press:${key}`),
    waitFor: async () => {
      if (!present(name, kind)) throw new Error(`locator ${name} never appeared`)
      calls.push(`wait:${name}`)
    },
    first() {
      return this
    },
    getByText: (text) => locator(text, 'dialog'),
    getByRole: (_role, options) => locator(options?.name ?? 'dialog', kind),
  })
  const page = {
    calls,
    getByRole: (_role, options) => locator(options?.name ?? 'button'),
    getByText: (text) => locator(text),
    locator: (selector) => locator(selector),
    waitForTimeout: async () => {},
    screenshot: async (options) => {
      onScreenshot?.(options.path)
      calls.push(`screenshot:${options.path}`)
    },
  }
  return { page, calls }
}

/**
 * A page that models the workspace picker's own state, without a browser.
 *
 * The directory is deliberately outside the home directory: the picker opens at
 * the host home directory, so a walk from Home cannot reach a directory outside
 * it and the driver has to use the path editor.
 * @param options - which controls exist and how the picker behaves.
 * @returns `{ page, calls }`.
 */
function pickerPage({
  chip = true,
  picker = true,
  menu = false,
  addOpens = true,
  editor = true,
  enters = true,
  crumbs = true,
  open = true,
  closes = true,
  adopts = true,
  rejects = undefined,
} = {}) {
  const calls = []
  const state = { dialog: false, menu: false, editing: false, draft: '', label: 'Choose workspace', crumbs: [], alert: undefined }
  const waiter = (attached, label) => async ({ state: want = 'visible' } = {}) => {
    const present = await attached()
    if (want === 'detached' ? present : !present) throw new Error(`${label} never reached ${want}`)
    calls.push(`wait:${want}:${label}`)
  }
  const chipLocator = {
    count: async () => (chip ? 1 : 0),
    click: async () => {
      calls.push('click:Choose workspace')
      state.dialog = picker && !menu
      state.menu = picker && menu
    },
    first() {
      return this
    },
    getByText: (text, options) => {
      const matches = () => (options?.exact === true ? state.label === text : state.label.includes(text))
      return {
        count: async () => (matches() ? 1 : 0),
        waitFor: waiter(matches, 'chip label'),
      }
    },
  }
  const editLocator = {
    count: async () => (editor ? 1 : 0),
    click: async () => {
      calls.push('click:Edit path')
      state.editing = true
    },
    first() {
      return this
    },
    waitFor: waiter(async () => state.dialog && editor, 'Edit path'),
  }
  const inputLocator = {
    count: async () => (state.editing ? 1 : 0),
    fill: async (value) => {
      calls.push(`fill:${value}`)
      state.draft = value
    },
    press: async (key) => {
      calls.push(`press:${key}`)
      if (!enters) return
      state.editing = false
      state.crumbs = crumbs ? [state.draft.split('/').filter(Boolean).at(-1)] : []
    },
    first() {
      return this
    },
    waitFor: waiter(async () => state.editing, 'Edit path field'),
  }
  const addLocator = {
    count: async () => (state.menu ? 1 : 0),
    click: async () => {
      calls.push('click:Add workspace…')
      state.menu = false
      state.dialog = addOpens
    },
    first() {
      return this
    },
    waitFor: waiter(async () => state.menu, 'Add workspace…'),
  }
  const crumbLocator = {
    getByText: (text) => ({ count: async () => (state.crumbs.includes(text) ? 1 : 0) }),
  }
  const dialogLocator = {
    count: async () => (state.dialog ? 1 : 0),
    waitFor: waiter(async () => state.dialog, 'dialog'),
    getByRole: () => crumbLocator,
    getByText: () => ({ count: async () => 0 }),
  }
  const openLocator = {
    count: async () => (state.dialog && open ? 1 : 0),
    click: async () => {
      calls.push('click:Open')
      if (rejects !== undefined) {
        state.dialog = false
        state.alert = rejects
        return
      }
      state.dialog = !closes
      if (adopts) state.label = 'project'
    },
    first() {
      return this
    },
  }
  const alertLocator = {
    count: async () => (state.alert === undefined ? 0 : 1),
    first() {
      return this
    },
    innerText: async () => state.alert ?? '',
  }
  const page = {
    calls,
    getByRole: (role, options) => {
      if (role === 'dialog') return dialogLocator
      if (role === 'alert') return alertLocator
      if (role === 'textbox') return inputLocator
      if (options?.name === 'Open') return openLocator
      return chipLocator
    },
    getByLabel: () => editLocator,
    getByText: (text) => (text === 'Add workspace…' ? addLocator : { count: async () => 0, first() { return this } }),
    waitForTimeout: async () => {},
  }
  return { page, calls }
}

/**
 * A page that only emits the driver's recorded events.
 * @returns `{ on, emit }`.
 */
function eventPage() {
  const handlers = new Map()
  return {
    on(event, handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler])
    },
    emit(event, value) {
      for (const handler of handlers.get(event) ?? []) handler(value)
    },
  }
}

const TARGET = '/srv/lab/project'

test('onboarding helpers click the expected controls', async () => {
  const { page, calls } = fakePage()
  await dismissOnboarding(page)
  assert.ok(calls.includes('click:Continue'))
  assert.ok(calls.includes('click:Add API Key'))
  assert.ok(calls.includes('click:Configure later'))
})

test('send, openSession and screenshot drive the page', async () => {
  const { page, calls } = fakePage()
  await send(page, 'hello')
  assert.ok(calls.includes('fill:hello'))
  assert.ok(calls.includes('press:Enter'))
  await openSession(page, 'session title')
  assert.ok(calls.includes('click:session title'))
  await screenshot(page, 'shot.png')
  assert.ok(calls.includes('screenshot:shot.png'))
})

test('a page error fails the open check and keeps no screenshot', async () => {
  const page = eventPage()
  const watched = watchPage(page)
  page.emit('console', { type: () => 'log', text: () => 'quiet' })
  page.emit('console', { type: () => 'error', text: () => 'console boom' })
  page.emit('pageerror', new Error('boom'))
  page.emit('requestfailed', { method: () => 'GET', url: () => 'http://127.0.0.1:1/x.js' })
  assert.deepEqual(watched.errors, ['console boom'])
  assert.deepEqual(watched.pageErrors, ['Error: boom'])
  assert.deepEqual(watched.failures, ['GET http://127.0.0.1:1/x.js'])
  assert.doesNotThrow(() => assertNoPageError([]))

  const screenshots = []
  await assert.rejects(
    confirmPageLoaded({ page: fakePage().page, pageErrors: watched.pageErrors, path: 'web.png', screenshots }),
    /uncaught error: Error: boom/,
  )
  assert.deepEqual(screenshots, [])
})

test('the open check keeps a screenshot and records its path', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-lab-web-shot-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'web.png')
  const { page } = fakePage({ onScreenshot: (target) => writeFileSync(target, 'png') })
  const screenshots = []
  assert.equal(await confirmPageLoaded({ page, pageErrors: [], path, screenshots }), path)
  assert.ok(existsSync(path))
  assert.deepEqual(screenshots, [path])
})

test('chooseWorkspace enters the directory through the path editor and requires adoption', async () => {
  const { page, calls } = pickerPage()
  await chooseWorkspace(page, TARGET)
  assert.deepEqual(calls, [
    'click:Choose workspace',
    'wait:visible:dialog',
    'click:Edit path',
    `fill:${TARGET}`,
    'press:Enter',
    'wait:detached:Edit path field',
    'click:Open',
    'wait:detached:dialog',
    'wait:visible:chip label',
  ])
})

test('chooseWorkspace names the host rejection instead of the missing workspace', async () => {
  const { page, calls } = pickerPage({ rejects: 'not a workspace directory' })
  await assert.rejects(
    () => chooseWorkspace(page, TARGET),
    /the host rejected \/srv\/lab\/project: not a workspace directory/,
  )
  assert.ok(calls.includes('click:Open'))
})

test('chooseWorkspace opens the directory picker from the workspace menu', async () => {
  const { page, calls } = pickerPage({ menu: true })
  await chooseWorkspace(page, TARGET)
  assert.deepEqual(calls, [
    'click:Choose workspace',
    'wait:visible:Add workspace…',
    'click:Add workspace…',
    'wait:visible:dialog',
    'click:Edit path',
    `fill:${TARGET}`,
    'press:Enter',
    'wait:detached:Edit path field',
    'click:Open',
    'wait:detached:dialog',
    'wait:visible:chip label',
  ])
})

test('chooseWorkspace throws when the add entry opens nothing', async () => {
  const { page } = pickerPage({ menu: true, addOpens: false })
  await assert.rejects(chooseWorkspace(page, TARGET), /"Add workspace…" entry did not open/)
})

test('chooseWorkspace throws when the page offers no workspace picker', async () => {
  const { page } = pickerPage({ chip: false })
  await assert.rejects(chooseWorkspace(page, TARGET), /no "Choose workspace" button/)
})

test('chooseWorkspace throws when the picker does not open', async () => {
  const { page } = pickerPage({ picker: false })
  await assert.rejects(chooseWorkspace(page, TARGET), /picker did not open/)
})

test('chooseWorkspace throws when the picker offers no path editor', async () => {
  const { page } = pickerPage({ editor: false })
  await assert.rejects(chooseWorkspace(page, TARGET), /no "Edit path" field/)
})

test('chooseWorkspace throws when the picker does not enter the directory', async () => {
  const { page } = pickerPage({ enters: false })
  await assert.rejects(chooseWorkspace(page, TARGET), /did not enter \/srv\/lab\/project/)
})

test('chooseWorkspace throws when the breadcrumb does not name the directory', async () => {
  const { page } = pickerPage({ crumbs: false })
  await assert.rejects(chooseWorkspace(page, TARGET), /shows no project after entering \/srv\/lab\/project/)
})

test('chooseWorkspace throws when the picker offers no Open button', async () => {
  const { page } = pickerPage({ open: false })
  await assert.rejects(chooseWorkspace(page, TARGET), /no "Open" button/)
})

test('chooseWorkspace throws when the picker stays open', async () => {
  const { page } = pickerPage({ closes: false })
  await assert.rejects(chooseWorkspace(page, TARGET), /stayed open after Open/)
})

test('chooseWorkspace throws when the page does not adopt the workspace', async () => {
  const { page } = pickerPage({ adopts: false })
  await assert.rejects(chooseWorkspace(page, TARGET), /does not show the workspace project after selection/)
})

/**
 * The error Playwright raises when a wait runs out, named as its TimeoutError.
 * @returns the timeout error.
 */
function deadlineError() {
  const error = new Error('page.waitForFunction: Timeout 30000ms exceeded.')
  error.name = 'TimeoutError'
  return error
}

/**
 * A page whose boot predicate and boot-screen read run against a document stub.
 *
 * The shell wait is the only page code under test, so the stub lets the tests
 * run the driver's real predicate and read: the boot-screen selector, the text
 * requirement and the deadline order all execute rather than being mimicked.
 * @param options - body text, the boot screen's text, and the error a wait rejects with.
 * @returns `{ page, calls, restore }`.
 */
function shellPage({ bodyText = '', bootText, waitError } = {}) {
  const calls = []
  const screen = bootText === undefined ? null : { textContent: bootText }
  const previous = 'document' in globalThis ? globalThis.document : undefined
  globalThis.document = {
    body: { innerText: bodyText },
    querySelector: (selector) => {
      calls.push(selector)
      return selector === '[data-dsh-boot]' ? screen : null
    },
  }
  return {
    calls,
    restore() {
      if (previous === undefined) delete globalThis.document
      else globalThis.document = previous
    },
    page: {
      waitForFunction: async (predicate, options) => {
        calls.push(`timeout:${String(options?.timeout)}`)
        if (waitError !== undefined) throw waitError
        if (predicate() === true) return
        throw deadlineError()
      },
      evaluate: async (callback) => callback(),
    },
  }
}

test('the shell wait accepts a page that replaced its boot screen', async (t) => {
  const { page, calls, restore } = shellPage({ bodyText: 'Choose workspace' })
  t.after(restore)
  await waitForShell(page)
  assert.ok(calls.includes('[data-dsh-boot]'))
  assert.ok(calls.includes(`timeout:${String(SHELL_TIMEOUT_MS)}`))
})

test('the shell wait names the boot screen that never cleared', async (t) => {
  const { page, restore } = shellPage({ bodyText: 'HARNESSLoading plugins…', bootText: 'HARNESS\nLoading plugins…' })
  t.after(restore)
  await assert.rejects(waitForShell(page), /stayed on its boot screen: HARNESS Loading plugins…/)
})

test('the shell wait names a recorded page error before the boot screen', async (t) => {
  const { page, restore } = shellPage({ bodyText: 'HARNESSLoading plugins…', bootText: 'HARNESS\nLoading plugins…' })
  t.after(restore)
  await assert.rejects(
    () => waitForShell(page, { pageErrors: ['Error: the plugin bundle threw'] }),
    /uncaught error before the Web GUI finished loading: Error: the plugin bundle threw/,
  )
})

test('the shell wait names an empty body', async (t) => {
  const { page, restore } = shellPage()
  t.after(restore)
  await assert.rejects(waitForShell(page), /never showed a usable shell: the body stayed empty/)
})

test('the shell wait names a page that went away instead of an empty body', async (t) => {
  const { page, restore } = shellPage()
  t.after(restore)
  page.evaluate = async () => {
    throw new Error('Target page, context or browser has been closed')
  }
  await assert.rejects(waitForShell(page), /the page went away before the Web GUI showed a usable shell/)
})

test('the shell wait keeps a wait rejection that is not the deadline', async (t) => {
  const waitError = new Error('Target page, context or browser has been closed')
  const { page, calls, restore } = shellPage({ waitError })
  t.after(restore)
  await assert.rejects(waitForShell(page), /Target page, context or browser has been closed/)
  assert.ok(!calls.includes('[data-dsh-boot]'))
})

test('browserPresent is true only when a Chromium executable is installed', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-lab-browser-'))
  const executable = process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell'
  try {
    // An empty bucket is not an install.
    assert.equal(browserPresent(root), false)
    // Dependencies alone are not a browser.
    mkdirSync(join(root, 'node_modules', 'playwright'), { recursive: true })
    writeFileSync(join(root, 'node_modules', 'playwright', 'index.js'), '')
    assert.equal(browserPresent(root), false)
    // An install-shaped directory without an executable is still not a browser.
    mkdirSync(join(root, 'chromium_headless_shell-1140', 'chrome-headless-shell-nested'), { recursive: true })
    assert.equal(browserPresent(root), false)
    // The Playwright layout with the executable counts.
    const install = join(root, 'chromium_headless_shell-1140', 'chrome-headless-shell-nested')
    writeFileSync(join(install, executable), '')
    assert.equal(browserPresent(root), true)
    // A removed root is not an install either.
    rmSync(root, { recursive: true, force: true })
    assert.equal(browserPresent(root), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
