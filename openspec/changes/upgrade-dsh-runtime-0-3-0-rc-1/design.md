# Design

## Target release facts

- Version `0.3.0-rc.1`, published on the npm registry; its `dist-tags.next` points at it, while `latest` stays `0.2.2-rc.5`.
- The 0.3.0 line is the target because it is the line whose upgrade guides carry the breaking surfaces this plugin touches (`tool-registry-roots` and `node-24-22-3`); the `latest` line's newest patch, 0.2.2-rc.5, predates both. The guides for `v0.2.2-rc.3`, `v0.2.2-rc.4`, `v0.2.2-rc.5`, `v0.2.3-alpha.1` through `-alpha.4` and `v0.3.0-alpha.1` were triaged as well; apart from those two entries none reaches a surface this plugin uses.
- An exact pin deliberately excludes profiles still on `latest`: a profile running 0.2.2-rc.5 is refused by the compatibility gate unless it holds an exact-version exemption, which is what the pin already does for every release other than the pinned one.
- The published package declares `engines.node: "^24.22.3 || >=26.13.1"`.
- The source tag `dsh-v0.3.0-rc.1` declares `packageManager: "pnpm@11.28.5"` in its root `package.json`, which is the version the repository already pins. The pnpm pin therefore does not move; the requirement's sentence changes only the release it names.
- Tag date 2026-12-12; the tag commit is the release merge for this version.

## Contract diff for 0.2.2-rc.2 → 0.3.0-rc.1

Sources: the installed 0.2.2-rc.2 declarations under `$(npm root -g)/@deepseek-ai/dsh/node_modules/@deepseek-ai/<package>/lib/types/`, and the DSH source at tag `dsh-v0.3.0-rc.1`.

| Surface | 0.2.2 | 0.3.0 | Verdict | Plugin site |
| --- | --- | --- | --- | --- |
| `tools.definitions()` | present | removed; `getAll(scope?)` replaces it | **breaking** | `reviewer.js` |
| `tools.register(tool, { when })` | per-agent `when` predicate | `register(tool)` only; second argument dropped without an error | **breaking, silent** | `lib/init.js`, `lib/tools/query.js` |
| `tools.restrict({ deny })` | no scope requirement in the message | throws without a scoped context; denies only inherited tools | semantic | `reviewer.js` |
| `tools/change` | listener errors stop the emit | all listeners run, errors aggregate into `AggregateError` | semantic | `reviewer.js` |
| `subprocess.spawn` spec, `handle.done`, `collected.*.readFrom` | — | field-for-field identical | unchanged | `lib/openspec.js` |
| `workingDirectory.get/ensure/set/defaultDirectory` | — | signatures identical; `set` now writes `workspace-root/change` | semantic | `lib/tools/shared.js`, `lib/worktree/create.js` |
| `systemPrompt.section` / `getSectionOrder` | duplicate names throw; empty text discarded | repeated names allowed; a text that becomes empty emits a retirement notice | semantic | `lib/policy.js` |
| `skills.registerProvider`, `commands.register`, `agents.list/get`, `agent/created`, `agent/status` | — | identical | unchanged | `lib/admin.js`, `lib/skill.js`, `lib/policy.js` |
| `llm`, `subagents`, `connection.admit`, `ctx.inject`, `ctx.effect`, `ctx.on`, `ctx.get`, `ctx.logger` | — | identical | unchanged | `lib/tools/review.js`, `lib/review/settings.js` |
| `webServer.register` | `WebRoute { kind, path, handler }` | adds `auth?: WebAuthenticationRule`; **defaults to `required`**; handler gains an optional `peer` | semantic | `lib/review/settings.js` |
| `dsh.client` manifest, `exports['./client']`, `window.__ModuleLoader__.load` | — | identical (optional metadata fields only) | unchanged | `package.json`, `client.js` |
| `plugins.row.config`, `conversation.chat.turnTail`, `TurnTailOwnerProps`, `TurnLocation`, `SessionEvent.time` | — | identical | unchanged | `client.js` |

The client face needs no change: both slots, their owner props, the module loader protocol and the React API surface the page uses are unchanged, and the package ships no compiled styles.

## Decision: management-tool gate moves to agent-scoped registration

`0.3.0` drops the `when` predicate, so the three management tools would stay visible in every agent. The guide's replacement, an `AgentToolRegistry` included in `ctx.tools` and driven by `set(agent, names)`, requires importing `@deepseek-ai/dsh-tools`, which `project-invariants` forbids at runtime.

The plugin therefore registers the three definitions on the agent's own scoped context (`agent.ctx.tools.register`) when `/opsx-admin` opens the block, keeps the returned disposer per agent, and calls it when the block closes: `/opsx-admin off`, the agent's `running → idle` transition, or the plugin's own disposal. 0.3.0 documents `register` as "register in the calling scope", so the entry lands in that agent's layer and reaches no other agent. The catalogue, the `/opsx-admin` command and the tool shapes do not change; only the registry holding the definitions changes.

A closed block leaves no definition registered, so a model request for `openspec_init` fails as an unknown tool exactly as it does today. The fake Host context models per-agent layers instead of a `when` predicate.

## Decision: reviewer reads the global snapshot through `getAll()`

The reviewer computes its deny set from the unscoped catalogue. `tools.getAll()` with no scope reads the root the unscoped context selects, which is the same view `definitions()` returned. The reviewer's scoped context only decides visibility for its own agent, so the deny set keeps covering every global tool name.

`restrict` still runs on the preset scope. The preset mounts the reviewer through its `plugins:` rows, so the entry context is scoped; the candidate-runtime check below confirms it instead of assuming it. If a live run reports an unscoped context, the fix belongs to the preset composition, not to a fallback that silently drops the restriction.

## Decision: the review channel declares its own authentication policy

0.3.0 defaults a registered route to `auth: 'required'`, which inserts a framework admission step in front of a handler that already admits requests through `connection.admit(headers)`. The plugin declares `auth: 'anonymous'` explicitly: the handler remains the single admission point, its 401/403 responses, headers and tests keep their meaning, and the route behaves as it does on 0.2.2. The behaviour is deliberately preserved rather than migrated, because the channel is fetched by the same-origin page through `connection.rpc.call`, and a second admission step would change the reachable set without a requirement asking for it.

## Decision: the Node preflight learns the caret comparator

The declared range `^24.22.3 || >=26.13.1` is not parseable by `scripts/node-version.mjs`, which implements `>=`, `>`, `<=`, `<` and `=`. The preflight is the only gate that decides whether tests start, and bootstrap, the lab and the coverage gate all read it, so the comparator set grows by `^`:

- `^X.Y.Z` means `>=X.Y.Z` and the same major (a major-zero target is out of scope; the repository pins major 24).
- The alternative form `A || B` is evaluated as today: the runtime satisfies the range when it satisfies every comparator of at least one alternative.
- Any other syntax still throws, so a future range the parser does not understand fails closed instead of admitting a runtime.

`test/contributor-docs.test.mjs` treats the manifest's range as `^>=(\d+)\.` and expects the documents to restate it verbatim; both scans move to "the manifest range matches the configured primary major" and "the documents state the manifest's range", so the single-source rule keeps its force.

## Decision: primary Node major stays 24

The DSH floor names two supported lines. The repository keeps its primary major at 24, because that is the lower bound the compatibility claim is about and the previous DSH upgrades verified the floor. `scripts/bootstrap.sh` downloads the version recorded in `coverage.baseline.json` into the shared bucket, so that file is hand-edited to `v24.22.3` before the manifest range changes; the later regeneration rewrites it with the same version and the new range. `coverage.config.json` is untouched. The host shell currently runs Node 26, which satisfies the range for running the plugin but is not a qualifying test runtime, so verification uses the bucket runtime.

## Reviewed and accepted: system-prompt admissions

`lib/policy.js` returns `''` for agents whose working directory is not an OpenSpec project. 0.3.0 never admits a section that starts empty, so those agents receive no prompt section and no notice. Only an agent that moves from an OpenSpec project to a non-project directory produces "The earlier instructions from openspec-flow:policy no longer apply.", which states the truth after a worktree exit. No change is made.

## Verification plan

1. Provision the runtime before any manifest edit: set `coverage.baseline.json`'s `node.version` to `v24.22.3` by hand — that release satisfies both the old `>=24.9.0` range and the new `^24.22.3` range — run `scripts/bootstrap.sh --deps-only` so the baseline lookup downloads that version into the shared bucket, and confirm `node --version` reports `v24.22.3`. Only then write the new `engines.node`; bootstrap resolves its download version from the baseline file, so the two edits cannot be reversed.
2. Install `@deepseek-ai/dsh@0.3.0-rc.1` into a separate prefix; record `dsh --version`.
3. In an isolated `DSH_HOME`, add the working tree with `link:` and run `--dump-config`; require an `openspec-flow` row and no `skipping profile bundle` diagnostic.
4. Start that candidate profile on a spare port with the isolated home; confirm the plugin mounts, `/opsx-admin` opens and closes the management tools, `openspec_inspect` answers, and the review channel admits an admitted request and rejects a forged one.
5. Run `npm run verify` and `npm run openspec:check` on the bucket runtime.

The candidate runtime runs against a copied profile directory; the live profile and the live DSH install are not replaced by this change.

## Verification results

Steps 1-5 ran on the provisioned 24.22.3 runtime.

1. `scripts/bootstrap.sh --deps-only` installed the 24.22.3 bucket, reused the dependencies and the Playwright browser, and wrote the toolchain record; the bucket runtime reports `v24.22.3`.
2. The candidate prefix reports `0.3.0-rc.1`.
3. The isolated home plus a `link:` install produced a dump containing `id: openspec-flow` and nothing on stderr.
4. The candidate Web boot printed its URL and no skipped-bundle diagnostic, so the plugin and its reviewer preset activated on the new runtime. The review channel answered `401 unauthorized` without credentials and, with the printed trust token, `HTTP 200` with a `reviewSettings/get` result. This step found a real defect: 0.3.0 reads `connection.authentication` through the reading scope while admitting, so the route answered `400` with `cannot get property "connection.authentication" without inject` until the injected scope carried that service and the handler passed method, URL and transport. Both edits are in `lib/review/settings.js`.
5. `npm run verify` reported new-code line, branch and function coverage at 100% with no violations, and `npm run openspec:check` passed 244 items with 0 failures.

Not run: a live model turn. The model-facing half of step 4 — the management tools absent until `/opsx-admin`, `openspec_inspect` answering — rests on `test/admin.test.mjs` and `test/integration.test.mjs`, which drive the same gate against the fake Host. The user decided against a paid turn, so a live catalog stays the residual risk below.

## Open risks

- The live model-facing catalog was not observed: the candidate turn was skipped by the user's decision, so the management-tool gate on a real Host rests on the integration tests rather than a live catalog.
- `restrict` on the preset scope is confirmed only by the candidate boot; a failure there is a composition change, not a plugin fallback.
- The route's reachability under `auth: 'anonymous'` is confirmed by step 4; if the framework no longer admits an anonymous route, the declaration moves to `required` and the handler's own admit is dropped.
- `getAll()` needs the unscoped root that app-boot mounts as `tool-registry-native`; step 4 covers it.
