# review-documentation Specification

## Purpose
Defines the single user-facing review document and the checks that keep it aligned with the plugin's tools, configuration and record layout.

## Requirements

### Requirement: The review document covers the whole review system

`docs/review.md` SHALL describe: the purpose of review, the entry table and pipeline, the directory and tree review objects, how an entry's profile `object` selects its flow, the phase boundaries, concurrent reviews, the serial apply lock, reviewer modes and models, policy locking and configuration, the report and finding contract, severity, verdict, readiness, records, failure handling, the no-git exception and the `policy`/`enabled`/`available`, `mode` and `independent` status fields.

#### Scenario: A reader starts from the document

- **WHEN** a reader opens `docs/review.md`
- **THEN** the document explains the directory and tree flows and both reviewer modes without requiring another file

#### Scenario: The document explains the object split

- **WHEN** the reader reaches the object section
- **THEN** it states that a directory entry reviews the change artifacts and a tree entry the committed git tree
- **AND** it states that the entry name does not select the flow

#### Scenario: The document explains the gates

- **WHEN** the reader reaches the gates
- **THEN** it states that `openspec_apply_next` waits for the `pipeline.beforeApply` entry
- **AND** it states that a git worktree apply seals the draft at the first apply with a commit the plugin constructs on the apply branch
- **AND** it states that `openspec_archive` waits for the `pipeline.beforeArchive` entry when that entry is enabled and the project has git, and proceeds without it otherwise

#### Scenario: The document explains the phase boundary

- **WHEN** the reader reaches the phase boundary
- **THEN** it states that a directory entry can be resumed before apply started and cannot be resumed after
- **AND** it states that a plan change during apply needs the user's written waiver

#### Scenario: The document explains the concurrency contract

- **WHEN** the reader reaches the concurrency section
- **THEN** it states that several changes may hold draft reviews at the same time
- **AND** it states that one change applies and archives at a time
- **AND** it states that another change's apply entry is refused while the lock is held, while its draft review remains available
- **AND** it states that another change's uncommitted planning files do not block the holding change's seal, apply review or archive
- **AND** it states that each lock lives in its domain's worktree git directory or under `openspec/.review/`; a store change also uses its store domain, and a session outside every root uses the change root
- **AND** it states that a store change applied from another project is refused until the first project archives

#### Scenario: The document explains the manual release

- **WHEN** the reader looks for how to unblock a paused change
- **THEN** it states that removing every lock file named in the refusal releases the locks
- **AND** it states where the lock files live
- **AND** it states that only the user may remove them and the agent must ask the user
- **AND** it states that the next apply entry acquires fresh locks

#### Scenario: The document explains the no-git exception

- **WHEN** the reader reaches the apply object section
- **THEN** it states that a new policy created by this plugin in a project without git locks every tree entry disabled
- **AND** it states that a legacy policy may still record a tree entry enabled but status reports it unavailable
- **AND** it states that a change with no policy reports `policy: false` and archive does not wait

#### Scenario: The document explains the status fields

- **WHEN** the reader reaches the status description
- **THEN** it explains `policy`, `enabled` and `available`, including that unavailable takes precedence over an unset policy
- **AND** it explains `mode` and `independent`: the locked `reviewers` value determines them for an enabled and available entry, a disabled or unavailable entry reports `self`/`false`, and a recorded review reports its recorded values

#### Scenario: The document explains the frozen reviewer

- **WHEN** the reader reaches the reviewer section
- **THEN** it states that the reviewer runs the installed plugin artifact
- **AND** it states that editing plugin sources does not change the installed copy or reload the reviewer
- **AND** it states that new plugin logic takes effect only after a reinstall

### Requirement: The document names the live tools and actions

The document SHALL name `openspec_review`, `openspec_reviewer`, their actions, `openspec_apply_next` and `openspec_archive` exactly as registered. It SHALL NOT name a removed tool or an OpenSpec CLI command.

#### Scenario: Tools are checked

- **WHEN** the documentation test reads the tool registrations
- **THEN** every tool named in the document exists and every action is in the live schema

#### Scenario: A removed tool is documented

- **WHEN** the document names a tool or action that is not registered
- **THEN** the documentation test fails

### Requirement: The document matches configuration defaults

The document SHALL list the default review configuration written by `openspec_init`: a `directory` profile used by `draft` and a `tree` profile used by `apply`, each with enabled true, reviewers 0, waitMinutes 15 and reviewer model inherit, plus the pipeline `beforeApply: "draft"` and `beforeArchive: "apply"`. It SHALL state that reviews have no round cap and that no round-cap key exists in the project review file or the row config.

#### Scenario: A default changes

- **WHEN** a contributor changes a default profile value in the code
- **THEN** the documentation test fails until `docs/review.md` is updated

#### Scenario: A key is renamed

- **WHEN** a project review file key is renamed in the code
- **THEN** the documentation test names the stale key

#### Scenario: A round cap is documented

- **WHEN** the document lists a `maxRounds` key or a round-cap default
- **THEN** the documentation test fails

#### Scenario: The optional defaults are documented

- **WHEN** the document lists the default profile values
- **THEN** it names `passCriteria: "major"`, `allowDeferred: true` and `allowRejected: true`

### Requirement: The document matches the record layout

The document SHALL state the legacy review root `openspec/.review/<store>#<change>/`, the records `review.json`, `apply-review.json` and `<entry>-review.json`, the round directories `round-N`, `apply-round-N` and `<entry>-round-N`, the `cards/<sessionKey>-<kind>-<phase>-<round>.json` layout with the entry name as `kind`, the short session key and the earlier kind-less card name, the `cards` marker and delivery watermark, the apply lock locations and fields, and the `openspec/.gitignore` entry.

#### Scenario: The record path changes

- **WHEN** the implementation changes the record root or file names
- **THEN** the documentation test fails

#### Scenario: An entry record is documented

- **WHEN** the documentation test reads `docs/review.md`
- **THEN** it finds the `draft`/`apply` names and the `round-N`, `apply-round-N` and `<entry>-round-N` forms

#### Scenario: The earlier card name is documented

- **WHEN** a reader looks up the earlier card name
- **THEN** the document states that the kind-less name stays readable

#### Scenario: The lock layout is documented

- **WHEN** the documentation test reads `docs/review.md`
- **THEN** it finds the apply lock path and every field name the lock module exports

#### Scenario: The card layout is documented

- **WHEN** the card file directory or name pattern changes
- **THEN** the documentation test fails until `docs/review.md` describes the new layout

### Requirement: README links the document

The README SHALL link `docs/review.md` from its review section.

#### Scenario: The link is missing

- **WHEN** the README loses the link
- **THEN** the documentation test fails

### Requirement: The document states the reviewer boundary and validation owner

`docs/review.md` SHALL state that the independent reviewer's model-facing catalog contains `read`, `grep`, `glob`, `read_image`, `web_search`, `web_fetch` and `openspec_reviewer`, with `read_image` conditional on the Host `attachments` service; that inherited Host tools are masked; and that apply review start and resume run strict validation, with the result carried in the brief. It SHALL NOT claim that the reviewer validates the change itself.

#### Scenario: Document names the reviewer catalog

- **WHEN** `docs/review.md` is read
- **THEN** it lists only the seven reviewer tools, conditions `read_image` on the `attachments` service, and says inherited Host tools are masked

#### Scenario: Document names the image-read prerequisites

- **WHEN** `docs/review.md` describes `read_image`
- **THEN** it states the Host `attachments` service and an image-capable route are required

#### Scenario: Document names the validation owner

- **WHEN** the review document describes apply review
- **THEN** it says the plugin runs strict validation at start or resume and the brief carries the result

### Requirement: The document describes batch disposition

`docs/review.md` SHALL state that finding `dispose` and `waive` accept `dispositions` for several findings in one call, that the batch is atomic, that the single `id` form remains, that a plan-change `waive` takes `files` and not `dispositions`, and that `deferred` needs a note because the old `issue` field is no longer accepted and old records keep it.

#### Scenario: Document names the batch parameter

- **WHEN** the review document is read
- **THEN** it shows a `dispositions` example and states that one call can dispose several findings
- **AND** it keeps a single-`id` example

#### Scenario: Document states the atomic rule

- **WHEN** the review document describes a batch
- **THEN** it states that an invalid entry leaves every finding unchanged

#### Scenario: Document states the deferred rule

- **WHEN** the review document describes `deferred`
- **THEN** it requires a note
- **AND** it states that the old `issue` field is no longer accepted and old records keep it

#### Scenario: Document separates the plan-change waiver

- **WHEN** the review document describes `waive`
- **THEN** it states that a plan-change waiver takes `files` and not `dispositions`

### Requirement: The document states the reviewer read targets and the resume gate

`docs/review.md` SHALL state that `openspec_reviewer` `read` supports `brief`, `own-report` with an optional `round`, `findings` and `status`; that `dispositions` belongs to `action: "dispose"` or a finding `action: "waive"`; that `resume` opens no new round while a recorded finding is open; and that `start` and `resume` reject `dispositions`.

#### Scenario: The document lists the read targets

- **WHEN** `docs/review.md` describes the reviewer tool
- **THEN** it names `brief`, `own-report` with an optional `round`, `findings` and `status`

#### Scenario: The document states the dispose-then-resume order

- **WHEN** `docs/review.md` describes a new review round
- **THEN** it says every recorded finding must be disposed before `resume` opens the next round
- **AND** it says `start` and `resume` reject `dispositions`

#### Scenario: The document separates the disposition actions

- **WHEN** `docs/review.md` describes `dispositions`
- **THEN** it says the batch belongs to `action: "dispose"` or a finding `action: "waive"`
- **AND** it does not describe `resume` as carrying dispositions

### Requirement: The document explains the card surface

The document SHALL explain the card files and the `<reviewDir>/card-delivery.json` watermark, the `reviewCards/get` endpoint and turn binding, the `conversation.chat.turnTail` query and rendering, the collapsed and expanded card, the entry name as the card kind, the complete expanded report, the plan-change waiver section, the no-truncation and no-pagination rule, the fixed Chinese labels, the write points and the fact that no card data enters the session log or the model-visible surface.

#### Scenario: A reader opens the review document

- **WHEN** a reader reaches the review-card section
- **THEN** it names the card files, the entry kind, the endpoint and the turn-tail rendering
- **AND** it states that the expanded card contains the full report body and the plan-change waiver
- **AND** it states that the expanded card does not truncate or paginate
- **AND** it states that no card data enters the session log or the model-visible surface

#### Scenario: A write point changes

- **WHEN** a card write point is added or removed in code
- **THEN** the documentation test fails until the document lists the new set

### Requirement: The document states the model reporting rule

The document SHALL state that the plugin instructs the model, through the shipped skills, the reviewer brief and the policy text, to write only a short note for information the report cannot express and the user must know, not to restate the report, and that the reviewer brief instructs the reviewer to write no summary after submitting.

#### Scenario: The model rule is documented

- **WHEN** a reader reaches the model behavior section
- **THEN** it states the short-note rule
- **AND** it states that the reviewer brief forbids a summary

### Requirement: The document states the verification boundary

The document SHALL state that DSH verification runs in a self-provided, isolated, clean DSH prepared by the agent, never the development host profile, configuration or sessions. The agent SHALL run the card-file, endpoint and rendering checks that can be automated there; only a check that cannot be automated in that DSH, such as a visual Web GUI review, may remain the user's self-verification boundary.

#### Scenario: A reader checks verification

- **WHEN** a reader reaches the verification boundary
- **THEN** it states that the development host is not used
- **AND** it states that the agent prepares and runs the isolated-DSH checks
- **AND** it names any visual GUI check that remains the user's self-verification

### Requirement: The review document states the apply brief base and diff scope

`docs/review.md` SHALL state that the apply brief names the base reference and identifies its source as the seal commit, an explicit base, or the merge base; that the diff starts at the base tree while the whole committed current tree is the review object; that an empty diff does not mean the change needs no implementation; and that `openspec_review` accepts an optional `base` for the explicit source.

#### Scenario: The reader reaches the apply brief description

- **WHEN** a reader reads the apply brief description in `docs/review.md`
- **THEN** the document names the three base sources and the diff scope
- **AND** it states that an empty diff does not mean the change needs no implementation
- **AND** it names the optional `base` parameter as the explicit source

### Requirement: The README `openspec_review` row names the optional base

The README `openspec_review` row SHALL name the optional `base` parameter for apply review.

#### Scenario: The reader scans the tool table

- **WHEN** a reader reads the `openspec_review` row in `README.md`
- **THEN** the row names the optional `base` for apply review

### Requirement: The document qualifies dispositions with the review kind

`docs/review.md` SHALL state that `dispose` and a finding `waive` name their review kind explicitly, that a draft record refuses both once apply started, and that every dispose example and every stated dispose next action carries the kind.

#### Scenario: Document states the review kind

- **WHEN** the review document describes `dispose` and a finding `waive`
- **THEN** it states that `review` is required
- **AND** it names `draft` and `apply`

#### Scenario: Document states the draft freeze

- **WHEN** the review document describes a draft disposition after apply started
- **THEN** it states that the draft record refuses `dispose` and a finding `waive`

#### Scenario: Examples and next actions carry the kind

- **WHEN** the review document shows a dispose example or names a dispose next action
- **THEN** the example passes `review` and the stated next action carries `review=<kind>`

### Requirement: The README states the disposition kind and the freeze

The README review section SHALL state that `dispose` and a finding `waive` require the review kind, that a draft record refuses both once apply started, and SHALL name the kind-qualified dispose next action instead of the unqualified one. The documentation test SHALL assert both sentences and the qualified next action in the README.

#### Scenario: README states both rules

- **WHEN** the README review section is read
- **THEN** it states that the review kind is required for a disposition
- **AND** it states that a draft record refuses a disposition once apply started

#### Scenario: README names the qualified next action

- **WHEN** the README states the next action after an open finding
- **THEN** the action carries `review=<kind>`

#### Scenario: The test fails on a missing README sentence

- **WHEN** the README drops either sentence or the qualified next action
- **THEN** the documentation test fails and names the README

### Requirement: The review document states the requirement length gate

`docs/review.md` SHALL state that the draft review checks the 500-character requirement-description limit, that an ADDED description over the limit and a MODIFIED description that grows over the limit block apply, that a length-only block names draft `resume` rather than `dispose`, and that an unchanged or shortened legacy description does not.

#### Scenario: The document describes the draft gate

- **WHEN** the document describes the draft requirement length check
- **THEN** it names the 500-character limit, the two blocking cases, the resume next action and the legacy exception
- **AND** it does not claim that the author should compress the text

### Requirement: The review document states the official handling

`docs/review.md` SHALL state the official handling for an overlong requirement: do not compress existing text, keep one behavior per requirement, move examples and edge cases into scenarios, and split an existing long requirement only in a user-requested dedicated change that preserves its header and scenarios and adds removed behaviors as ADDED requirements.

#### Scenario: The document describes an overlong requirement

- **WHEN** the document describes an overlong requirement
- **THEN** it gives the no-compression rule and the dedicated-change split procedure

### Requirement: The README states the draft length gate

`README.md` SHALL state that draft review blocks an overlong ADDED description and a MODIFIED description that grows over the limit, that a length-only block is cleared by draft `resume`, and SHALL name `docs/review.md` for the handling.

#### Scenario: The README review section describes the gate

- **WHEN** the README review section describes draft review
- **THEN** it names the length gate, the resume next action and links `docs/review.md`

### Requirement: The document states the refined card display

`docs/review.md` SHALL state that the collapsed summary counts findings by severity and shows no next action, that the card payload counts `verifiedDeferred` and `verifiedRejected` findings, that unrecorded optional finding and disposition rows are omitted, and that same-state readiness reasons are merged into one line.

#### Scenario: A reader reaches the refined card description

- **WHEN** a reader reads the card section of `docs/review.md`
- **THEN** the document states the per-severity summary without a next action
- **AND** it states that unrecorded optional rows are omitted
- **AND** it states that same-state readiness reasons are merged

#### Scenario: The card counts the new terminal statuses

- **WHEN** a reader reaches the card count description
- **THEN** the document names `verifiedDeferred` and `verifiedRejected` among the card payload counts

### Requirement: The review document states the shared brief report contract

`docs/review.md` SHALL state that every entry's brief renders one report contract for the current round from the same source, and that the contract names the finding id rule, the verification statuses and when verifications are empty.

#### Scenario: Document describes the shared contract

- **WHEN** a reader opens the review document
- **THEN** it states that every entry's brief renders one round-aware report contract from the same source
- **AND** it names the finding id rule and the empty-verifications first-round case

#### Scenario: The document names the new verification statuses

- **WHEN** a reader opens the brief contract description
- **THEN** the document names `verified-deferred` and `verified-rejected` beside the existing verification statuses
- **AND** it states that the contract names the pass criteria and disposition switches

### Requirement: The README names the optional apply baseline

The README `openspec_review` row SHALL name the optional `baseline` parameter with its `draft` default and `none` value.

#### Scenario: The README row names baseline

- **WHEN** a reader reads the `openspec_review` row in `README.md`
- **THEN** the row names the optional `baseline` and its `draft` default
- **AND** it names the `none` value

### Requirement: The review document describes the no-draft apply path

`docs/review.md` SHALL state that an explicit `baseline: "none"` skips the draft record, intent, plan-drift and plan-change-waiver checks; requires an explicit base; records the baseline; refuses a change with a draft record; records `none` for a draft-disabled policy; and keeps the draft-policy gate for the default path.

#### Scenario: The review document describes the no-draft path

- **WHEN** a reader reads the apply review section in `docs/review.md`
- **THEN** the document states which draft checks an explicit `none` baseline skips
- **AND** it states that the default path keeps the draft-policy gate

#### Scenario: The review document requires an explicit base

- **WHEN** the document describes an explicit `baseline: "none"`
- **THEN** it states that a non-empty `base` is required and that no merge-base fallback is used
- **AND** it states that a draft-disabled policy keeps its existing base fallback

#### Scenario: The review document refuses a no-draft review over a draft record

- **WHEN** the document describes an explicit `baseline: "none"`
- **THEN** it states that an existing draft record refuses the no-draft baseline

#### Scenario: The review document records the draft-disabled baseline

- **WHEN** the document describes a draft-disabled policy
- **THEN** it states that the apply record carries the `none` baseline

### Requirement: The review document describes the review ignore write

`docs/review.md` SHALL state that `openspec/.gitignore` is written only when git does not ignore the legacy review directory, and that a non-git project keeps writing it.

#### Scenario: The review document describes the ignore behavior

- **WHEN** the document describes review records and `openspec/.gitignore`
- **THEN** it states that the ignore line is written only when git does not ignore the legacy review directory

#### Scenario: The review document describes the non-git behavior

- **WHEN** the document describes a project without git
- **THEN** it states that the ignore line is still written

#### Scenario: The review document describes the shared-root skip

- **WHEN** the document describes a git project's shared review root
- **THEN** it states that no `openspec/.gitignore` is written and no git check-ignore runs

### Requirement: The document states the shared review root

The document SHALL state the git review root `<git common dir>/openspec-flow/review/<store>#<change>/`, its nested-root suffix, the one-time copy marker, that a removed shared record is not restored, that legacy cards remain readable until the copy, and that the shared root writes no ignore file and runs no git check-ignore.

#### Scenario: The shared root is documented

- **WHEN** the documentation test reads `docs/review.md`
- **THEN** it finds the git common directory root and the legacy root

#### Scenario: The nested root suffix is documented

- **WHEN** a nested OpenSpec root uses a suffixed record name
- **THEN** the document states that suffix and why it exists

#### Scenario: The one-time copy is documented

- **WHEN** a legacy record exists at the old root
- **THEN** the document states that first access copies it once, writes a marker, and does not restore a removed shared record

#### Scenario: The legacy card fallback is documented

- **WHEN** cards still live under the legacy root and no shared record exists
- **THEN** the document states that the card reader reads them until the record is copied

### Requirement: The document states the review-card writers and visibility

The document SHALL state that only the reporting session writes a review card: `self-report` in a self review and reviewer `submit` in an independent review. It SHALL state that `wait` and `report` write no review card and that an independent review does not deliver or bind a review card for the changer session, including a card written before this rule.

#### Scenario: The writer set is documented

- **WHEN** a reader reaches the review-card section
- **THEN** the document names `self-report` and reviewer `submit` as the review-card writers
- **AND** it states that `wait` and `report` write no review card

#### Scenario: The changer visibility rule is documented

- **WHEN** the document describes card delivery
- **THEN** it states that an independent review does not deliver a review card to the changer session
- **AND** it states that existing changer review cards are withheld as well

### Requirement: The document states the change name in the card summary

The document SHALL state that the collapsed summary shows the change name between the phase title and the review kind and omits the segment when the name is absent or empty.

#### Scenario: The summary order is documented

- **WHEN** a reader reaches the card shape description
- **THEN** the document names the change name between the phase title and the review kind
- **AND** it states that a missing name omits the segment

### Requirement: The document states unique card delivery and batch lookup

`docs/review.md` SHALL state that the card endpoint returns each card file once even when several project roots share one review root, that it accepts a batch `turns` request answered as `byTurn`, that the client merges turn queries and falls back to single-turn requests on failure, that the per-session watermark matches sequential requests and is written once per directory per batch, and that git root resolution is cached per project root.

#### Scenario: The document states the card lookup rules

- **WHEN** `docs/review.md` is read
- **THEN** it states the unique per-file delivery across shared review roots
- **AND** it states the batch `turns` request and the `byTurn` answer
- **AND** it states the client merge and the single-turn fallback
- **AND** it states the watermark equivalence and the once-per-directory write
- **AND** it states that card files are selected by the session key in the file name
- **AND** it states that git root resolution is cached per project root

### Requirement: The README states the batch card request

The README review section SHALL state that `reviewCards/get` accepts a batch turn request, that each card file is returned once when project roots share a review root, and SHALL name `docs/review.md` for the lookup and delivery rules.

#### Scenario: The README names the batch lookup

- **WHEN** the README review section is read
- **THEN** it states the batch turn request and the unique card answer
- **AND** it names `docs/review.md` for the rules

### Requirement: The review document states the seal location

`docs/review.md` SHALL state that a git worktree apply seals on the apply branch, that the seal does not enter main until land and a private ref keeps the base reachable, that the change directory and plugin-written `openspec/.gitignore` may stay uncommitted there and are removed or restored before land, that a worktree-disabled git project keeps the committed-`HEAD` seal and commits those paths, and that a rebase leaves the recorded base and the replayed seal as two commits.

#### Scenario: The document names the seal location

- **WHEN** the reader reaches the seal description
- **THEN** it states that the seal commit is not on main until land and that a private ref keeps it reachable

#### Scenario: The document names the land copy handling

- **WHEN** the reader reaches the seal description
- **THEN** it states that for a git worktree apply the change directory and the plugin-written ignore file may stay uncommitted in main and are removed or restored before the land fast-forward

#### Scenario: The document names the compatibility seal

- **WHEN** the reader reaches the seal description
- **THEN** it states that a worktree-disabled git project keeps the committed-`HEAD` seal

#### Scenario: The document names the two seal commits after a rebase

- **WHEN** the reader reaches the seal description
- **THEN** it states that a rebase rewrites the branch seal while the recorded base stays pinned by the ref

### Requirement: The review document states the execution preflight

`docs/review.md` SHALL state that draft review checks requirement anchors and task test/script paths, that a requirement name with no main-spec baseline, a delta whose main spec file is missing, or an undeclared missing path blocks apply, that a baseline only another unarchived change supplies is cleared by waiting for that change to archive and resuming the draft review, that the result is recorded and shown in the brief, and that the first apply entry and apply review recheck it.

#### Scenario: The document describes the preflight

- **WHEN** the document describes the draft execution preflight
- **THEN** it names the anchor check, the task path check, the recorded result and the blocking effect
- **AND** it names draft `resume` as the clearing action for a no-finding block
- **AND** it names the wait-for-the-adding-change route for a baseline another unarchived change supplies
- **AND** it states that the first apply entry and apply review recheck the result

### Requirement: The README states the draft execution preflight

`README.md` SHALL state that draft review blocks an unresolvable requirement anchor and an undeclared missing test or script path, that a no-finding block is cleared by draft `resume`, and SHALL name `docs/review.md` for the handling.

#### Scenario: The README review section describes the preflight

- **WHEN** the README review section describes draft review
- **THEN** it names the execution preflight, the resume next action and links `docs/review.md`

### Requirement: The review document states the stale-round block

`docs/review.md` SHALL state that editing the change artifacts during an open draft round gives one watch notice per changed object version, that the reviewer submits `blocked`, that a blocked attempt does not consume a round number, and that `resume` archives the attempt under `round-N/revisions/MM/` and refreshes the same round. It SHALL state that the archived brief, hashes, report, cause and notice stay readable and that the unreported-round reuse rule requires an unchanged object.

#### Scenario: The document states the no-edit rule

- **WHEN** the review document is read
- **THEN** it states that a draft round must not be edited and names the watch notice

#### Scenario: The document qualifies the reuse rule

- **WHEN** the review document describes resuming an unreported round
- **THEN** it states that the reuse and the missing wakeup apply only while the object is unchanged

#### Scenario: The document states the recovery

- **WHEN** the review document describes a blocked attempt
- **THEN** it states that `resume` archives the attempt and refreshes the same round
- **AND** it states that the round number does not advance

#### Scenario: The document states the audit

- **WHEN** the review document describes an archived attempt
- **THEN** it names the revision directory and the preserved brief, hashes, report, cause and notice

### Requirement: The review document states the cross-change boundary

`docs/review.md` SHALL state that another change's artifacts are outside a review's finding scope, that a concern about another change belongs in `outOfScope`, that a change whose draft round has no report must not be asked to edit its artifacts, and that the plugin refuses a finding whose location names another change.

#### Scenario: The document states the finding boundary

- **WHEN** a reader reaches the report and finding contract
- **THEN** the document states that another change's artifacts are outside the finding scope

#### Scenario: The document states the refusal

- **WHEN** a reader looks for what happens to a cross-change finding
- **THEN** the document states that the report is refused and the concern belongs in `outOfScope`

#### Scenario: The document states the open-round rule

- **WHEN** a reader reaches the cross-change boundary
- **THEN** the document states that a change whose draft round has no report must not be asked to edit its artifacts

### Requirement: The document states the project review file

`docs/review.md` SHALL state that `openspec/reviews.json` is the project's source of review parameters, its `profiles`, `reviews` and `pipeline` shape, that entry names are arbitrary kebab-case names and not limited to `draft` and `apply`, that an entry's profile `object` selects the flow, the `beforeApply` and `beforeArchive` defaults, and the first-lock `configPath` exception.

#### Scenario: The file layout is described

- **WHEN** a reader looks up how to configure a review
- **THEN** the document names `openspec/reviews.json`, the profiles, the entries, the pipeline, both object types, the `configPath` exception and a minimal example that includes a non-default entry

### Requirement: The document states the file failure and locking boundary

`docs/review.md` SHALL state that a missing or invalid file fails creation and review start except with `reviewEnabled: false` or `configPath`; source facts recorded; that edits affect only new changes and never relock; that a legacy policy reads with defaults, and the first start or resume with `configPath` SHALL supplement it once with schema 3 and added objects, no source/legacy object; that the row `reviews` section is ignored; `reviewEnabled` is the only switch; and the page is read-only.

#### Scenario: The failure behavior is described

- **WHEN** a reader looks up a missing or invalid file
- **THEN** the document states that change creation and review start fail instead of falling back to defaults, and names the two exceptions

#### Scenario: The migration is described

- **WHEN** a reader looks up the row config's `reviews` section
- **THEN** the document states that the section is ignored and reported, and names `openspec/reviews.json` as the replacement

#### Scenario: The locking boundary is described

- **WHEN** a reader looks up what happens to a locked change
- **THEN** the document states that the policy snapshot and the source hash are recorded, that edits affect only new changes, and that no relock exists

#### Scenario: The legacy supplement is described

- **WHEN** a reader looks up a legacy policy
- **THEN** the document states the default reading and the one-time `configPath` supplement, including its schema version and the facts it does not add

### Requirement: The README states the project review file

`README.md` SHALL state that review parameters come from `openspec/reviews.json`, that `openspec_init` writes the default file, that `reviews` entries name profiles whose `object` selects the flow, that `pipeline` names the apply and archive gate entries with `draft`/`apply` defaults, that a missing or invalid file fails review instead of defaulting unless `reviewEnabled` is false or the call supplies `configPath`, that the row config keeps only `reviewEnabled`, and SHALL name `docs/review.md`.

#### Scenario: A reader looks up review configuration

- **WHEN** a reader opens the README review section
- **THEN** it names the project review file, the entry table, the pipeline and the read-only page

#### Scenario: The README drifts from the code

- **WHEN** the row config switch or the file path changes in the code
- **THEN** the documentation test fails until the README matches

#### Scenario: The README names the optional fields

- **WHEN** the README review section describes the profile parameters
- **THEN** it names `passCriteria`, `allowDeferred` and `allowRejected` with their defaults

#### Scenario: The README states the readiness rule

- **WHEN** the README review section describes readiness
- **THEN** it states that only in-threshold findings block readiness
- **AND** it states that `pass` requires every in-threshold finding resolved

### Requirement: The document states the attempt revision layout

`docs/review.md` SHALL state that a refreshed directory round keeps its previous attempts under `round-N/revisions/MM/`, and another entry under `<entry>-round-N/revisions/MM/`, as `brief.md`, an optional `report.json` and the recorded hashes, cause and archive time, and that the review record lists them in a `revisions` array.

#### Scenario: The layout is documented

- **WHEN** a reader looks up where a replaced attempt is stored
- **THEN** the document names the `round-N/revisions/MM/` form and the record's `revisions` array

#### Scenario: The preserved facts are documented

- **WHEN** a reader looks up the audit facts
- **THEN** the document names the brief, hashes, optional blocked report, cause and archive time

### Requirement: The README states the blocked-round reuse

`README.md` SHALL state that a blocked draft attempt does not consume a round number, that `resume` refreshes the same round, and that the replaced attempt stays readable under `round-N/revisions/MM/`. It SHALL name `docs/review.md` for the details.

#### Scenario: The README states the reuse

- **WHEN** the README review section is read
- **THEN** it states that a blocked draft attempt does not consume a round number and that its audit stays readable

#### Scenario: The README links the document

- **WHEN** the README describes the blocked-round reuse
- **THEN** it names `docs/review.md`

### Requirement: The document states the pass criteria and finding resolution

`docs/review.md` SHALL state the severity order, the `passCriteria` threshold and its default, the disposition table for in-threshold and below-threshold findings, the `allowDeferred` and `allowRejected` switches, the full finding status list, the readiness and report verdict rules, and the `verifiedDeferred`/`verifiedRejected` counts.

#### Scenario: The threshold is documented

- **WHEN** a reader reaches the finding contract
- **THEN** the document states the severity order and that findings at or above `passCriteria` are in-threshold
- **AND** it names the default `major`

#### Scenario: The disposition table is documented

- **WHEN** a reader looks up finding dispositions
- **THEN** the document states that an in-threshold finding can only be fixed or user-waived
- **AND** it states that a below-threshold finding can be deferred or rejected only when its switch is true

#### Scenario: The finding statuses are documented

- **WHEN** a reader looks up finding statuses
- **THEN** the document lists `verified-deferred` and `verified-rejected` and states how `still-open` returns a finding to `open`

#### Scenario: Readiness and the report verdict are documented

- **WHEN** a reader looks up readiness
- **THEN** the document states that only in-threshold findings block readiness
- **AND** it states that `pass` requires every in-threshold finding resolved and `changes-requested` requires an unresolved in-threshold finding

#### Scenario: The status counts are documented

- **WHEN** a reader looks up the review status counts
- **THEN** the document names `verifiedDeferred` and `verifiedRejected`
- **AND** it states that `blocking` counts unresolved in-threshold findings

### Requirement: The document states the closed-finding rule

`docs/review.md` SHALL state that a `verified` or `waived` finding is closed, that a `dispose` or a finding `waive` on it is refused for the single `id` form and for a `dispositions` batch, and that the refusal names the current status and leaves the record unchanged.

#### Scenario: The document rules out a second disposition

- **WHEN** a reader reaches the finding disposition section
- **THEN** the document says a closed finding cannot be disposed again and that a refused call leaves the record unchanged
