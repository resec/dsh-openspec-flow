## MODIFIED Requirements

### Requirement: Shared parameter descriptions stay uniform and short

A parameter that keeps the same meaning across tools SHALL use one identical description on every tool. It SHALL state only what the value is, in at most one short sentence; when and how to pass it belongs in the skill, not the JSON Schema. The `store` parameter SHALL read `Registered store id.` and `change` `Change name.` on every tool that accepts them. `action`, `scope`, `name`, `reason` and `approvedBy` are excepted and keep a per-tool description stating what that tool accepts.

#### Scenario: Store description is uniform

- **WHEN** the tool surface is inspected
- **THEN** every tool exposing `store` describes it as `Registered store id.`
- **AND** no schema description repeats store usage guidance

#### Scenario: A shared description diverges

- **WHEN** a contributor changes one tool's description of `store` or `change`
- **THEN** `node --test test/` fails and names the mismatching tool

#### Scenario: A per-tool parameter keeps its own description

- **WHEN** the tool surface is inspected
- **THEN** `action`, `scope`, `name`, `reason` and `approvedBy` keep their own description on each tool that declares them
- **AND** every tool that enumerates an `action` names all of its accepted values in that description
- **AND** the uniformity walk skips them instead of reporting drift
