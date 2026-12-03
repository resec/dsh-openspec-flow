# Spec Delta

## MODIFIED Requirements

### Requirement: Legacy cards remain readable after the shared-root upgrade

The plugin SHALL keep cards written under the legacy review root readable after the shared-root upgrade. When no shared record exists for a change but a legacy record or legacy card directory exists, the client card reader SHALL return those cards from the legacy root until the record is copied, except a review card withheld by the independent-review delivery rule. The reader SHALL NOT copy or migrate the record. A `.migrated/<record name>` marker under the shared root SHALL end that fallback.

#### Scenario: A legacy card stays visible

- **WHEN** a card exists under `openspec/.review/<store>#<change>/cards/` and the shared root has no record for that change
- **AND** the delivery rule does not withhold it
- **THEN** `reviewCards/get` still returns that card

#### Scenario: A withheld legacy changer card stays hidden

- **WHEN** a legacy changer review card belongs to an independent review
- **THEN** `reviewCards/get` does not return it
- **AND** it is not bound to the turn

#### Scenario: A copied record reads shared cards

- **WHEN** the legacy record has been copied to the shared root
- **THEN** the card reader reads cards from the shared record directory

#### Scenario: A removed shared record does not resurrect legacy cards

- **WHEN** a migrated shared record is removed and the migration marker remains
- **THEN** the card reader does not return the retained legacy cards as if the review were current
