# Apply worktree

This document describes the change-scoped apply worktree, its state, locks, routing and the existing-branch review path.

## Creation

In a git project, `openspec_apply_next` creates or reuses:

```text
<main>/.cache/openspec-flow/worktrees/<store>#<change>
branch: openspec/apply/<slug>-<hash8>
```

The branch slug replaces every character outside `[A-Za-z0-9_-]` with `-`; the hash is the first eight hex characters of SHA-256 over the state key. The seal commit is constructed with a temporary index from the change directory and the plugin-written `openspec/.gitignore`, then attached to that branch and to `refs/openspec-flow/seal/<slug>-<hash>`; main's `HEAD`, index and working tree stay unchanged. Creation starts from the seal commit, so the drafted change is present without copying uncommitted files. A branch left by a removed abandoned checkout is reset to the new seal commit when no worktree uses it. The plugin adds `.cache/openspec-flow/worktrees/` to the local `<git common dir>/info/exclude` when needed, never to a tracked `.gitignore`.

A recorded worktree is reused only when it still exists, has its recorded branch checked out and has no uncommitted changes. A detached `HEAD`, another branch or dirt refuses with the branch or status lines, and the plugin leaves the state, the lock and the checkout, including the user's changes, untouched so the user can commit, check out the branch or remove the worktree themselves. Stashing is not a remedy: a resync does not read the change directory, so a stashed plan change would be missing from the tree the apply review and land later use.

The per-change lock is acquired before creation and kept across apply. The lifecycle lock is not used for creation; it serializes removal, land and archive. A state with `status: landing` belongs to land and is refused by apply. A failed creation restores the session to main, removes the worktree, deletes only a branch the call created itself, deletes any state it wrote and releases the lock; a seal-created branch and its seal ref remain so a retry can reuse them.

`worktree.enabled` defaults to `true`. Setting it to `false` keeps the previous single-tree apply for compatibility or diagnosis; new work should leave it on.

## Session and routing

After creation, `openspec_apply_next` moves the changer session with the Host `workingDirectory` service and returns:

```text
worktree: { path relative to root.path, branch, base, mainRoot }
root.path: the main worktree
```

`openspec_mark_task_done` and `openspec_inspect` `action: "validate"` run against the worktree. `openspec_inspect` `list`, `status`, `show`, `instructions` and `context` stay main-worktree reads, so during apply they show main's pre-apply planning copy: task counters stay at the pre-apply values until land updates main, even while the worktree copy advances. Draft review and intent stay in main; the seal commit is built there but referenced only by the apply branch and the seal ref, not by main's history until land.

The apply cache keys on `cwd + change + store`. When the state names a different worktree, the old cache entry is not reused.

## Existing branch or PR worktree

`openspec_review` apply `start` and `resume` accept `worktree`. The path must be a linked checkout in the same git common directory, not the main worktree, clean and contain the change. The reviewer is activated in that directory. The plugin writes a review-only state with `sealedCommit: null`, the explicit base, and null lock fields, and never creates, moves or deletes the checkout.

## State

A git project keeps one state file per change:

```text
<git common dir>/openspec-flow/apply/<store>#<change>.json
```

It carries `schemaVersion`, `change`, `store`, `mainRoot`, `worktree`, `branch`, `baseCommit`, `sealedCommit`, `status`, `createdAt`, `lastUsedAt`, `lockToken` and `lockPid`, and may carry `cleanup` with `worktreeRemoved`, `branchRemoved`, `at` and `error`. `store` is `null` without a store. `baseCommit` is the apply base; `sealedCommit` is the draft seal, or `null` for a standalone PR branch. `lockToken` and `lockPid` are the per-change lock owner, or `null` for a PR state or after release. `status` is `active`, `landing` or `archived`. No dependency-cache, browser, DSH-profile, port or environment field is stored; an unknown field is rejected.

Writes use a temporary file and a rename. A corrupt or incomplete state is reported, not replaced.

## Locks

```text
<git common dir>/openspec-flow/lifecycle.lock.d
<git common dir>/openspec-flow/changes/<store>#<change>.lock.d
```

A lock is created by writing an owner record into a temporary directory and renaming the complete directory into place. The owner record carries `schema`, `token`, `pid`, `at` and `what`. A waiter polls until its timeout, then fails naming the owner; acquisition never removes a dead owner's lock, and apply is no exception: a dead owner fails the acquisition with a message naming `openspec_apply_worktree action=recover` with the scope and the owner token, and only that action deletes the lock. A caller may re-enter with the state's recorded token from the same pid.

The lifecycle lock is acquired first and released last. A change lock is acquired second and released first. Acquiring the lifecycle lock while holding the same change's lock is refused, because that would hand the change lock over to the lifecycle lock; another change's lock does not block it. A lifecycle request that names no change cannot show which change it concerns, so it is refused while the process holds any change lock in the same git common directory. Releasing one change lock drops only that lock's entry.

Release removes the directory only when the caller's token still matches. A changed owner is left in place and reported. A missing lock releases idempotently.

## Inspection and recovery

`openspec_inspect` with `action: "worktree"` is read-only and returns:

```text
status: ready | repair-required | unavailable
root: { path, source }            # resolved OpenSpec root of the main checkout; absent when it has none
state: { path?, exists, valid, error?, change?, store?, worktree?, branch?, status? }
locks: [{ scope, path, held, state?, reason?, owner?, alive?, recovery? }]  # recovery: { path, state, reason?, owner? }
worktree: { path?, exists }
repair: { action: none | recover | cleanup | manual, scope?, expectedOwner?, message? }
```

The root is resolved from the main checkout, so it is never the session directory an apply moved into the worktree. `state.path`, `state.worktree`, `locks[].path`, `locks[].recovery.path` and `worktree.path` are relative to `root.path`; a path outside it, such as the checkout of a user-created worktree when the root sits elsewhere, stays absolute and is not rewritten with `..`. A project with no resolved root carries no `root` and keeps those paths absolute.

The `repair.action` is `none`, `recover`, `cleanup` or `manual`. A git project with no state reports `unavailable`. An archived state whose cleanup is incomplete, including a legacy archived state whose worktree still exists, gives `cleanup` and points at a land retry. A missing worktree without a cleanup record or corrupt state gives `manual`; a lock directory with no usable owner gives `manual` naming the lock; a dead lock gives `recover` with the scope and owner token. A leftover recovery mutex (`<lock>.recover.d`) is reported with its own owner and state; a mutex left by a dead process or without a usable owner gives `manual` naming that directory, while a live mutex is only reported because a recovery is running. The action does not inspect npm, pnpm, Chromium, DSH profiles or ports.

## Land and remove

`openspec_apply_worktree` exposes three actions:

```json
{ "action": "recover", "change": "add-dark-mode", "scope": "change", "expectedOwner": "<token>" }
{ "action": "land", "change": "add-dark-mode", "approvedBy": "user" }
{ "action": "remove", "change": "add-dark-mode" }
```

A land or remove result carries the same `root` as the inspection, and its `manifest`, `worktree` and `path` fields are relative to `root.path`, or absolute when they fall outside it.

`land` runs in main under the lifecycle and a fresh change lock. When the worktree is behind main and the apply review is ready, it writes `rebaseReview` to the apply record under the review-directory lock after verifying the change-lock owner, then refuses with the rebase, retest and re-review instruction. It releases the recorded apply change lock, acquires the lifecycle and fresh change locks, sets `landing`, and re-reads main. When the lifecycle or fresh change lock cannot be taken, land fails before the merge and keeps the state `active`; it re-creates the released change lock under its recorded owner without waiting only when the path is still free, and otherwise reports the owner that took it while the handover failure stays the reported error. A change lock that was missing before stays missing. A failure after the handover keeps the fresh change lock and records its token. If main moved, it writes the marker for the new head and refuses. It also refuses a feature history with a merge commit and requires a linear rebase. Because the fast-forward moves main to the branch tip, it refuses, before it touches the planning copy, a worktree whose head is not the tip of the state's branch when that branch exists, even when that head carries the required tree; a missing branch is left to fail at the fast-forward. The refusal names the branch and leaves main, the state, the planning copy and the worktree unchanged, and does not write the marker. It requires an empty git index before it updates main. Otherwise it reconciles the main planning copy with the seal tree (matching untracked change-directory files and an untracked plugin-written `.gitignore` are removed; a tracked modified or deleted `.gitignore` is restored to its `HEAD` version; a differing or extra file refuses with its path), verifies the feature tree, runs `git merge --ff-only`, verifies the resulting main tree, archives and commits in the same section, writes `<common>/openspec-flow/landed/<land>.json` with `landCommit` and `landMode` (`fast-forward` for a new land, `legacy-merge` when a retry completes a pre-existing merge), marks the state `archived`, clears `rebaseReview` under the review lock, then deletes the seal ref, removes the plugin worktree and deletes its local branch while keeping the state and manifest. The archive commit stages only the archived change directory, `openspec/specs` and the removal of the source change directory; a staged path outside that scope refuses without committing, and a resumed archive commit is verified against the same scope. A failure before main is updated restores the pre-land planning copy; a failed fast-forward never resets or rewinds main; a concurrent commit stays reachable. `cleanup` records the two flags; a cleanup failure keeps `archived`, records `cleanup.error` and returns `cleanup.complete: false`. It never pushes. A failed archive or commit keeps the land commit and worktree for a retry; after a failed archive commit the interrupted staging stays in the index, so run a mixed `git reset` (which leaves the working tree untouched) before retrying. A refused resumed archive commit or an ambiguous archived directory keeps the state `landing`; inspect the commit's added archived directory and `git status`, restore one intended directory, then retry. A later land on an archived state with a manifest and incomplete cleanup retries only the cleanup; manifests that predate `landCommit` still read through their `mergeCommit` field.

`recover` removes the lock only when the observed token matches and the process is dead. It refuses a live owner, a changed owner or a missing owner, and does not delete state, worktrees, branches or review records. It creates its `<lock>.recover.d` mutex atomically with an owner file. When that mutex is already present, `recover` reads its owner: a live owner refuses as before, and a dead owner is moved aside and reclaimed only when the moved directory still holds the observed token and pid, then the recovery retries once; a mutex without a usable owner refuses and is left for the operator.

`remove` deletes only an archived plugin-created checkout (or an explicitly abandoned one with user approval and a reason) and keeps its branch. A PR worktree is refused. An archived state keeps its state file, seal ref and cleanup record, and the call succeeds without failing, when `cleanup.worktreeRemoved` is `true`, when the recorded checkout is gone or when its recorded branch is gone; only the call that removes the checkout deletes the state and the seal ref. When the checkout still exists and only the branch is gone, the call keeps the state and leaves the checkout in place: `openspec_inspect` reports `repair.action: "cleanup"` and a later `land` retries the cleanup.

`openspec_archive` refuses a plugin-created active or landing state and points at `openspec_apply_worktree action=land`.

## Non-goals

The plugin does not push. Landed-manifest history beyond one file per land and dependency caches are out of scope for the plugin; the repository-side push step is documented in [land-push.md](land-push.md). Migration of an existing main-applied change is manual. Existing merge commits already on main are not rewritten; only new land operations are linear.
