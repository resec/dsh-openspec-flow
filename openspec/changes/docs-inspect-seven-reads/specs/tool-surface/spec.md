## MODIFIED Requirements

### Requirement: Read surface is a single inspect entry

The plugin SHALL expose exactly one read tool, `openspec_inspect`, in the core block. Its `action` parameter SHALL select one of `list`, `status`, `show`, `instructions`, `context`, `validate` or `worktree`. The plugin SHALL NOT register `openspec_list`, `openspec_status`, `openspec_show`, `openspec_instructions`, `openspec_context`, `openspec_validate` or a separate worktree status tool.

#### Scenario: Seven reads share one entry

- **WHEN** an agent reads changes (`list`), a change status (`status`), a change or spec (`show`), an artifact instruction (`instructions`), the working context (`context`), validation findings (`validate`) or an apply worktree state (`worktree`)
- **THEN** every read is a call to `openspec_inspect` with the matching `action`

#### Scenario: Old read tool names are absent

- **WHEN** the model-facing catalog of an OpenSpec project is inspected
- **THEN** it contains `openspec_inspect` and no `openspec_list`, `openspec_status`, `openspec_show`, `openspec_instructions`, `openspec_context`, `openspec_validate` or worktree status entry

#### Scenario: Management block is unchanged

- **WHEN** the management block is closed
- **THEN** `openspec_inspect` remains available and `openspec_init`, `openspec_store_list` and `openspec_schemas` remain absent
