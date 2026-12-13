/**
 * Playwright helpers for the isolated Web GUI.
 *
 * The browser is loaded lazily so unit tests and headless-only runs do not
 * need Playwright. The browser binary path is set by the caller through
 * `PLAYWRIGHT_BROWSERS_PATH`.
 */

import { basename, resolve } from 'node:path'
import { findBrowserExecutable } from '../core/doctor.mjs'

/**
 * Load Playwright from the repository's development dependencies.
 * @returns the Playwright module.
 */
export async function loadPlaywright() {
  try {
    return await import('playwright')
  } catch (error) {
    throw new Error(`Playwright is not installed; run npm install. ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * Record console errors, uncaught page errors and failed requests for one page.
 *
 * A page error is kept in `pageErrors` only: the three lists are reported as
 * separate counts, so counting it as a console error too would double it.
 * @param page - Playwright page.
 * @returns `{ errors, pageErrors, failures }`.
 */
export function watchPage(page) {
  const errors = []
  const pageErrors = []
  const failures = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => {
    pageErrors.push(String(error))
  })
  page.on('requestfailed', (request) => failures.push(`${request.method()} ${request.url()}`))
  return { errors, pageErrors, failures }
}

/**
 * Launch Chromium and open one page.
 * @param options - URL, viewport and headless flag.
 * @returns `{ browser, page, errors, pageErrors, failures }`.
 */
export async function openPage({ url, headless = true, viewport = { width: 1440, height: 1200 }, browsersPath, fontConfig }) {
  if (browsersPath !== undefined) process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath
  if (fontConfig !== undefined) process.env.FONTCONFIG_FILE = fontConfig
  const { chromium } = await loadPlaywright()
  const browser = await chromium.launch({ headless })
  const context = await browser.newContext({ viewport })
  const page = await context.newPage()
  const watched = watchPage(page)
  if (url !== undefined) await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  return { browser, page, ...watched }
}

/**
 * Fail when the loaded page raised an uncaught error.
 * @param pageErrors - recorded uncaught page errors.
 * @returns nothing.
 */
export function assertNoPageError(pageErrors) {
  if (pageErrors.length > 0) {
    throw new Error(`the page raised an uncaught error: ${pageErrors.join('; ')}`)
  }
}

/**
 * Enforce the Web GUI open conditions and keep a screenshot of the page.
 * @param options - page, recorded page errors, screenshot path and the run's screenshot list.
 * @returns the screenshot path.
 */
export async function confirmPageLoaded({ page, pageErrors, path, screenshots }) {
  assertNoPageError(pageErrors)
  await screenshot(page, path)
  screenshots.push(path)
  return path
}

/**
 * Dismiss the preview notice and the get-started dialog when present.
 * @param page - Playwright page.
 * @returns nothing.
 */
export async function dismissOnboarding(page) {
  for (let pass = 0; pass < 2; pass++) {
    const continueButton = page.getByRole('button', { name: 'Continue', exact: true })
    if ((await continueButton.count()) > 0) {
      await continueButton.click()
      await page.waitForTimeout(700)
    }
    const addKey = page.getByRole('button', { name: 'Add API Key', exact: true })
    if ((await addKey.count()) > 0) {
      await addKey.click()
      await page.waitForTimeout(400)
      const later = page.getByRole('button', { name: 'Configure later', exact: true })
      if ((await later.count()) > 0) await later.click()
      await page.waitForTimeout(500)
    }
  }
  await page.waitForTimeout(700)
}

/**
 * Select a workspace through the directory picker and require the page to adopt it.
 *
 * The picker opens at the host home directory, so walking from `Home` only
 * reached a project that sat under that directory; the path editor names the
 * exact directory instead. The picker reports where it landed in its breadcrumb, and
 * the page reports the adoption by replacing the chip's placeholder label.
 * @param page - Playwright page.
 * @param directory - absolute project directory.
 * @returns nothing.
 */
export async function chooseWorkspace(page, directory) {
  const target = resolve(directory)
  const name = basename(target)
  const chip = page.getByRole('button', { name: 'Choose workspace', exact: true })
  if ((await chip.count()) === 0) throw new Error('the page shows no "Choose workspace" button')
  await page.waitForTimeout(800)
  await chip.click({ force: true, timeout: 20_000 })

  const dialog = page.getByRole('dialog', { name: 'Select Workspace Directory' })
  // The chip's gesture opens the browser directly when no workspace is listed,
  // and opens the workspace menu once at least one is; its add entry opens the
  // browser.
  const add = page.getByText('Add workspace…', { exact: true })
  const menuShown = await add.waitFor({ timeout: 5_000 }).then(() => true, () => false)
  if (menuShown) await add.click()
  try {
    await dialog.waitFor({ timeout: 15_000 })
  } catch {
    throw new Error(menuShown
      ? 'the "Add workspace…" entry did not open the directory picker'
      : 'the workspace picker did not open')
  }
  const edit = page.getByLabel('Edit path', { exact: true })
  if ((await edit.count()) === 0) throw new Error('the workspace picker shows no "Edit path" field')
  await edit.click()
  const input = page.getByRole('textbox', { name: 'Edit path', exact: true })
  if ((await input.count()) === 0) throw new Error('the workspace picker shows no "Edit path" field')
  await input.fill(target)
  await input.press('Enter')
  try {
    await input.waitFor({ state: 'detached', timeout: 15_000 })
  } catch {
    throw new Error(`the workspace picker did not enter ${target}`)
  }
  const crumb = dialog.getByRole('navigation').getByText(name, { exact: true })
  if ((await crumb.count()) === 0) throw new Error(`the workspace picker shows no ${name} after entering ${target}`)

  const open = page.getByRole('button', { name: 'Open', exact: true })
  if ((await open.count()) === 0) throw new Error('the workspace picker shows no "Open" button')
  await open.click({ force: true })
  try {
    await dialog.waitFor({ state: 'detached', timeout: 20_000 })
  } catch {
    throw new Error('the workspace picker stayed open after Open')
  }
  // A rejected directory closes the picker too, so name the host's reason
  // instead of blaming the chip for the missing workspace.
  const alert = page.getByRole('alert')
  if ((await alert.count()) > 0) {
    const reason = String(await alert.first().innerText()).trim()
    throw new Error(`the host rejected ${target}: ${reason === '' ? 'no reason given' : reason}`)
  }
  try {
    await chip.getByText(name).waitFor({ timeout: 15_000 })
  } catch {
    throw new Error(`the page does not show the workspace ${name} after selection`)
  }
}

/**
 * Open a session by its visible text.
 * @param page - Playwright page.
 * @param text - session title or first message.
 * @returns nothing.
 */
export async function openSession(page, text) {
  const item = page.getByText(text, { exact: false }).first()
  if ((await item.count()) > 0) {
    await item.click()
    await page.waitForTimeout(500)
  }
}

/**
 * Send one message from the composer.
 * @param page - Playwright page.
 * @param text - message text.
 * @returns nothing.
 */
export async function send(page, text) {
  const editor = page.locator('textarea, [contenteditable="true"]').first()
  await editor.click({ force: true, timeout: 20_000 })
  await editor.fill(text, { force: true })
  await editor.press('Enter')
}

/**
 * Wait for one text to appear.
 * @param page - Playwright page.
 * @param text - expected text.
 * @param timeout - maximum wait.
 * @returns nothing.
 */
export async function expectText(page, text, timeout = 15_000) {
  await page.getByText(text, { exact: false }).first().waitFor({ timeout })
}

/**
 * Save a screenshot.
 * @param page - Playwright page.
 * @param path - destination.
 * @returns nothing.
 */
export async function screenshot(page, path) {
  await page.screenshot({ path, fullPage: false })
}

/** Deadline for the application shell to replace the client boot screen. */
export const SHELL_TIMEOUT_MS = 30_000

/**
 * Read the client boot screen, if the page still shows it.
 *
 * The client mounts a boot screen carrying `data-dsh-boot` before the
 * application and removes it at mount, so a page that only carries text is
 * still booting. A read against a page that has gone away reports `unreadable`
 * instead of no screen, so the deadline names the page rather than an empty
 * body it never observed.
 * @param page - Playwright page.
 * @returns `{ present, text, unreadable }`.
 */
async function readBootScreen(page) {
  try {
    return await page.evaluate(() => {
      const screen = document.querySelector('[data-dsh-boot]')
      if (screen === null) return { present: false, text: '', unreadable: false }
      return { present: true, text: (screen.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 300), unreadable: false }
    })
  } catch {
    return { present: false, text: '', unreadable: true }
  }
}

/**
 * Wait until the client has replaced its boot screen with the application shell.
 *
 * The body must carry text and the boot screen must be gone: the boot screen's
 * hint text is body text, so requiring text alone reports a booting page as
 * open. On the deadline the recorded page error is named first, because a page
 * error is what stops a boot from clearing; then the boot screen's text; then
 * the page that went away; the empty body is named only when the page shows no
 * boot screen and the read succeeded. A rejection that is not the deadline
 * keeps its own error, because a closed browser or a protocol failure explains
 * itself better than a timeout message.
 * @param page - Playwright page.
 * @param options - deadline and the page errors recorded while the page loaded.
 * @returns nothing.
 */
export async function waitForShell(page, { timeout = SHELL_TIMEOUT_MS, pageErrors = [] } = {}) {
  try {
    await page.waitForFunction(() => {
      const body = document.body
      return body !== null && body.innerText.trim() !== '' && document.querySelector('[data-dsh-boot]') === null
    }, { timeout })
    return
  } catch (error) {
    if (error?.name !== 'TimeoutError') throw error
    if (pageErrors.length > 0) {
      throw new Error(`the page raised an uncaught error before the Web GUI finished loading: ${pageErrors.join('; ')}`)
    }
    const screen = await readBootScreen(page)
    if (screen.present) {
      throw new Error(`the Web GUI stayed on its boot screen: ${screen.text === '' ? 'no text' : screen.text}`)
    }
    if (screen.unreadable) throw new Error('the page went away before the Web GUI showed a usable shell')
    throw new Error('the Web GUI never showed a usable shell: the body stayed empty')
  }
}

/**
 * Check whether a Playwright browser is installed under one path.
 *
 * A bucket that merely exists does not count: an empty directory, a directory
 * holding only `node_modules` and a directory with an unrelated layout all
 * report false. The search reuses the doctor's executable lookup so the driver
 * and `doctor` cannot disagree about what "installed" means.
 * @param browsersPath - Playwright browser root.
 * @returns true when a Chromium executable exists under the root.
 */
export function browserPresent(browsersPath) {
  return findBrowserExecutable(browsersPath) !== undefined
}
