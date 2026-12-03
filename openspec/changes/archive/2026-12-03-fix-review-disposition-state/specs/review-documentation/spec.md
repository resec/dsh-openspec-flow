## ADDED Requirements

### Requirement: The document states the closed-finding rule

`docs/review.md` SHALL state that a `verified` or `waived` finding is closed, that a `dispose` or a finding `waive` on it is refused for the single `id` form and for a `dispositions` batch, and that the refusal names the current status and leaves the record unchanged.

#### Scenario: The document rules out a second disposition

- **WHEN** a reader reaches the finding disposition section
- **THEN** the document says a closed finding cannot be disposed again and that a refused call leaves the record unchanged
