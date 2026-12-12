import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const CONFIG = JSON.parse(readFileSync(join(ROOT, 'coverage.config.json'), 'utf8'))
const MANIFEST = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const CONTRIBUTING = readFileSync(join(ROOT, 'CONTRIBUTING.md'), 'utf8')
const AGENTS = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8')
const README = readFileSync(join(ROOT, 'README.md'), 'utf8')
const SCRIPTS = Object.keys(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts)

/** Documents that restate the CLI pin and the Node baseline for readers. */
const VERSION_DOCS = [
  ['README.md', README],
  ['AGENTS.md', AGENTS],
]

/** Phrases that introduce the bundled OpenSpec CLI version. */
const CLI_VERSION_CUES = [
  /OpenSpec (\d+\.\d+\.\d+)/g,
  /openspec@(\d+\.\d+\.\d+)/g,
  /OpenSpec\/blob\/v(\d+\.\d+\.\d+)/g,
  /\btag v(\d+\.\d+\.\d+)\b/g,
  /精确版本 `(\d+\.\d+\.\d+)`/g,
  /`version` 为 `(\d+\.\d+\.\d+)`/g,
  /`@fission-ai\/openspec` (\d+\.\d+\.\d+)/g,
]

/** Documents that restate the Node baseline or the engines range. */
const NODE_DOCS = [
  ['README.md', README],
  ['AGENTS.md', AGENTS],
  ['CONTRIBUTING.md', CONTRIBUTING],
]

/** Phrases that introduce the primary Node major. */
const NODE_MAJOR_CUES = [
  /Node (\d{1,2})(?:\.\d+){0,2}/g,
  /主版本 (\d{1,2})/g,
  /大版本 (\d{1,2})/g,
  /Node major (\d{1,2})/g,
  /`node` 不是 (\d{1,2})/g,
]

/**
 * Drop lines that describe the environment a measurement was taken in.
 *
 * A measured Node patch, or an older CLI used for a past benchmark or a
 * re-measurement, is a record of that run, not a statement of the supported
 * baseline.
 * @param markdown - document contents.
 * @returns the remaining lines.
 */
function versionClaims(markdown) {
  return markdown
    .split('\n')
    .filter((line) => !/测得|实测|复测|measured/i.test(line))
    .join('\n')
}

/**
 * Collect the literal captured by every cue.
 * @param text - text to scan.
 * @param cues - patterns whose first group is the version literal.
 * @returns the captured literals in source order.
 */
function captures(text, cues) {
  return cues.flatMap((cue) => [...text.matchAll(cue)].map((match) => match[1]))
}

/**
 * Read the major the first alternative of an engines.node range declares.
 * @param range - the manifest range.
 * @returns the major, or undefined when the range does not start with a comparator and a version.
 */
function primaryMajorOf(range) {
  const first = String(range).split('||')[0].trim()
  const match = /^(?:>=|<=|>|<|=|\^)?\s*v?(\d+)\./.exec(first)
  return match === null ? undefined : Number(match[1])
}

/**
 * Collect comparator-and-version claims that sit outside an occurrence of the manifest range.
 * @param text - document text with measured lines removed.
 * @param range - the manifest range that must cover every claim.
 * @returns the uncovered claims.
 */
function strayRangeClaims(text, range) {
  const covered = []
  let index = text.indexOf(range)
  while (index !== -1) {
    covered.push([index, index + range.length])
    index = text.indexOf(range, index + 1)
  }
  const stray = []
  for (const match of text.matchAll(/(?:>=|<=|>|<|=|\^)\s*v?\d+\.\d+\.\d+(?![-.\d])/g)) {
    const start = match.index
    if (!covered.some(([from, to]) => start >= from && start < to)) stray.push(match[0].trim())
  }
  return stray
}


const ROWS = {
  'Absolute floor': 'absolute',
  'New-code': 'newCode',
}

/**
 * Read the labelled coverage rows from the contribution document.
 * @param markdown - CONTRIBUTING.md contents.
 * @returns row label to line, branch and function values.
 */
function parseCoverageTable(markdown) {
  const rows = {}
  for (const line of markdown.split('\n')) {
    const cells = line.split('|').map((cell) => cell.trim())
    if (cells.length < 6) continue
    const label = cells[1]
    if (!Object.hasOwn(ROWS, label)) continue
    rows[label] = {
      line: Number.parseInt(cells[2], 10),
      branch: Number.parseInt(cells[3], 10),
      function: Number.parseInt(cells[4], 10),
    }
  }
  return rows
}

/**
 * Compare the documented rows with the gate configuration.
 * @param rows - parsed coverage rows.
 * @param config - coverage.config.json contents.
 */
function assertCoverageRows(rows, config) {
  for (const [label, key] of Object.entries(ROWS)) {
    const documented = rows[label]
    if (documented === undefined) throw new Error(`CONTRIBUTING.md has no ${label} row for line, branch and function`)
    const expected = config.thresholds[key]
    for (const metric of ['line', 'branch', 'function']) {
      if (documented[metric] !== expected[metric]) {
        throw new Error(
          `CONTRIBUTING.md ${label} ${metric} is ${documented[metric]}, coverage.config.json requires ${expected[metric]}`,
        )
      }
    }
  }
}

/**
 * Collect the npm scripts a document names.
 * @param markdown - document contents.
 * @returns script names in first-seen order.
 */
function documentedScripts(markdown) {
  const names = []
  for (const match of markdown.matchAll(/npm run ([a-z][\w:-]*)/gu)) {
    if (!names.includes(match[1])) names.push(match[1])
  }
  return names
}

test('CONTRIBUTING.md states the coverage floors from coverage.config.json', () => {
  assertCoverageRows(parseCoverageTable(CONTRIBUTING), CONFIG)
})

test('CONTRIBUTING.md documents check:pr with a base commit', () => {
  assert.match(CONTRIBUTING, /npm run check:pr/)
  assert.match(CONTRIBUTING, /npm run check:pr -- --base origin\/main/)
  assert.match(CONTRIBUTING, /read from the `--head` commit's tree, not from your working tree/u)
})

test('every npm run command in CONTRIBUTING.md exists in package.json', () => {
  const documented = documentedScripts(CONTRIBUTING)
  assert.ok(documented.includes('check:pr'), 'CONTRIBUTING.md does not document check:pr')
  assert.deepEqual(
    documented.filter((name) => !SCRIPTS.includes(name)),
    [],
    'CONTRIBUTING.md names a script that package.json does not define',
  )
})

test('a mislabelled or drifted row fails with the row and metric', () => {
  const relabelled = CONTRIBUTING.replace('| Absolute floor |', '| Absolute floors |')
  assert.throws(() => assertCoverageRows(parseCoverageTable(relabelled), CONFIG), /Absolute floor/)
  const drifted = CONTRIBUTING.replace('| New-code | 95% | 90% | 100% |', '| New-code | 95% | 85% | 100% |')
  assert.throws(() => assertCoverageRows(parseCoverageTable(drifted), CONFIG), /New-code branch/)
})

test('CONTRIBUTING.md links the worktree environment and resolves the browser path', () => {
  assert.match(CONTRIBUTING, /docs\/apply-worktree-dev\.md/)
  assert.match(CONTRIBUTING, /PLAYWRIGHT_BROWSERS_PATH/)
  assert.match(CONTRIBUTING, /--reset-browsers[^\n]*resolved browser directory/)
})

test('CONTRIBUTING.md names the baseline guard and the coverage commands', () => {
  assert.equal(CONFIG.thresholds.deltaMaxDrop, 1)
  assert.match(CONTRIBUTING, /1\.00 percentage point/)
  assert.match(CONTRIBUTING, /npm run verify/)
  assert.match(CONTRIBUTING, /npm run coverage -- --report-only/)
})

test('CONTRIBUTING.md requires exactly one active change', () => {
  assert.match(CONTRIBUTING, /exactly one active change/i)
  assert.doesNotMatch(CONTRIBUTING, /at least one active change/i)
})

test('CONTRIBUTING.md describes the labeled rebase landing', () => {
  assert.match(CONTRIBUTING, /`mergeable`/)
  assert.match(CONTRIBUTING, /gh pr merge --rebase/)
  assert.match(CONTRIBUTING, /merged tree equals the reviewed tree/)
  assert.match(CONTRIBUTING, /same-repository branch that is behind/)
  assert.match(CONTRIBUTING, /current pull request head/)
})

test('AGENTS.md permits the labeled same-repository sync', () => {
  assert.match(AGENTS, /update-branch/)
  assert.match(AGENTS, /never modifies PR code or a fork branch/)
  assert.match(AGENTS, /creates a merge commit on `main`/)
  assert.match(AGENTS, /recorded and merged in the same run/)
  assert.match(AGENTS, /re-listing returns the pull request as a not-behind landing candidate/)
  assert.match(AGENTS, /continues in the same run through/)
})

test('CONTRIBUTING.md and AGENTS.md separate owner-review from mergeable', () => {
  assert.match(CONTRIBUTING, /owner-review/)
  assert.match(CONTRIBUTING, /does not authorize landing/)
  assert.match(CONTRIBUTING, /never adds or removes `mergeable`/)
  assert.match(AGENTS, /owner-review/)
  assert.match(AGENTS, /writes only `owner-review` and never `mergeable`/)
})

test('AGENTS.md scopes the push step to the maintainer', () => {
  const pushLine = AGENTS.split('\n').find((line) => line.includes('origin/main') && line.includes('push'))
  assert.ok(pushLine, 'AGENTS.md has no push step naming origin/main')
  assert.match(pushLine, /maintainer/i)
  assert.match(AGENTS, /external contributions? (stop|end) at/i)
})

test('the README publish order names the maintainer', () => {
  const publishLine = README.split('\n').find((line) => line.includes('origin/main') && line.includes('推送'))
  assert.ok(publishLine, 'README.md has no publish step naming origin/main')
  assert.match(publishLine, /维护者/)
})


test('AGENTS.md states the online local completion path and the retarget step', () => {
  assert.match(AGENTS, /scripts\/pr-publish\.mjs --session <id> --apply/)
  assert.match(AGENTS, /gh pr merge --rebase/)
  assert.match(AGENTS, /scripts\/pr-local-land\.mjs verify <n> --session <id>/)
  assert.match(AGENTS, /retarget <n> --session <id> --apply/)
  assert.match(AGENTS, /pr-local-land\.mjs adopt <n> --tree <merged-tree> --session <id> --apply/)
  assert.match(AGENTS, /finish never adopts by itself/)
  assert.match(AGENTS, /accept the matching owner session without the lock token/)
  assert.match(AGENTS, /a supplied token must match/)
  assert.match(AGENTS, /releases the landing lock/)
  assert.match(AGENTS, /openspec_apply_worktree action=land/)
  assert.match(AGENTS, /publish only the archive commit/)
  assert.match(AGENTS, /check-main-push\.mjs/)
  assert.match(AGENTS, /push-landed --offline/)
  assert.match(AGENTS, /docs\/local-pr\.md/)
})

test('AGENTS.md states the offline local completion path and the deferred push', () => {
  assert.match(AGENTS, /offline-land/)
  assert.match(AGENTS, /npm run test:lab -- --mock-only/)
  assert.match(AGENTS, /stop at local `main` without a push/)
  assert.match(AGENTS, /push-landed --push --offline` publishes the deferred land and archive commits/)
  assert.match(AGENTS, /offline-land\.mjs record/)
  assert.match(AGENTS, /Local `main` leading `origin\/main` blocks a new online pull request and contributor landing/)
})

test('AGENTS.md excludes local pull requests from the scheduled watch', () => {
  assert.match(AGENTS, /local-prs\.json/)
  assert.match(AGENTS, /owner-managed/)
  assert.match(AGENTS, /landing\.lock/)
  assert.match(AGENTS, /`poll` reports its number as owner-managed/)
  assert.match(AGENTS, /never reviews, prepares, comments on, retargets, lands or merges it/)
})

/**
 * Compare every CLI version literal in the documents with the pin.
 * @param docs - document name and contents pairs.
 * @param pinned - the pinned version.
 */
function assertCliVersions(docs, pinned) {
  for (const [name, markdown] of docs) {
    const stated = captures(versionClaims(markdown), CLI_VERSION_CUES)
    assert.ok(stated.length > 0, `${name} must state the OpenSpec CLI version`)
    for (const version of stated) {
      assert.equal(version, pinned, `${name} states OpenSpec ${version}; package.json pins ${pinned}`)
    }
  }
}

test('README and AGENTS state the pinned CLI version', () => {
  const pinned = MANIFEST.dependencies['@fission-ai/openspec']
  assert.match(pinned, /^\d+\.\d+\.\d+$/)
  assertCliVersions(VERSION_DOCS, pinned)
})

test('a stale version label fails on the document that states it', () => {
  const pinned = MANIFEST.dependencies['@fission-ai/openspec']
  const staleTag = README.replaceAll(`tag v${pinned}`, 'tag v1.2.3')
  assert.notEqual(staleTag, README, 'README.md must carry a visible tag label to drift')
  assert.throws(() => assertCliVersions([['README.md', staleTag]], pinned), /README\.md states OpenSpec 1\.2\.3/)
  const staleProse = AGENTS.replace(`\`@fission-ai/openspec\` ${pinned}`, '`@fission-ai/openspec` 1.2.3')
  assert.throws(() => assertCliVersions([['AGENTS.md', staleProse]], pinned), /AGENTS\.md states OpenSpec 1\.2\.3/)
})

/**
 * Compare every Node major literal in the documents with the configured major.
 * @param docs - document name and contents pairs.
 * @param major - the primary Node major.
 */
function assertNodeMajors(docs, major) {
  for (const [name, markdown] of docs) {
    const stated = captures(versionClaims(markdown), NODE_MAJOR_CUES)
    assert.ok(stated.length > 0, `${name} must state the primary Node major`)
    for (const found of stated) {
      assert.equal(
        Number(found),
        major,
        `${name} states Node ${found}; coverage.config.json targets major ${major}`,
      )
    }
  }
}

test('README, AGENTS and CONTRIBUTING state the primary Node major', () => {
  const major = CONFIG.primaryNodeMajor
  const rangeMajor = primaryMajorOf(MANIFEST.engines.node)
  assert.notEqual(rangeMajor, undefined, 'package.json engines.node must start with a comparator and a major')
  assert.equal(
    rangeMajor,
    major,
    'coverage.config.json primaryNodeMajor must match the engines.node first alternative',
  )
  assertNodeMajors(NODE_DOCS, major)
})

test('a stale Node major fails on the document that states it', () => {
  const major = CONFIG.primaryNodeMajor
  const stale = CONTRIBUTING.replace(`Node ${major}`, 'Node 18')
  assert.notEqual(stale, CONTRIBUTING, 'CONTRIBUTING.md must state the Node major to drift')
  assert.throws(() => assertNodeMajors([['CONTRIBUTING.md', stale]], major), /CONTRIBUTING\.md states Node 18/)
})

test('README and CONTRIBUTING state the engines.node range', () => {
  for (const [name, markdown] of [['README.md', README], ['CONTRIBUTING.md', CONTRIBUTING]]) {
    const text = versionClaims(markdown)
    assert.ok(
      text.includes(MANIFEST.engines.node),
      `${name} must state the engines.node range ${MANIFEST.engines.node}`,
    )
    const stray = strayRangeClaims(text, MANIFEST.engines.node)
    assert.deepEqual(
      stray,
      [],
      `${name} states ${stray.join(', ')}; package.json requires ${MANIFEST.engines.node}`,
    )
  }
})

