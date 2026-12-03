# Proposal

## Why

`disposeFinding` validated only the requested status and the finding's severity. A finding that was already `verified` or `waived` could therefore be disposed again: after a user waived `R1-01` (major), `dispose status=fixed` was accepted, the waiver fields were overwritten and the blocker counted as open again, so a passed draft review fell back to `in-review`.

## What Changes

- Refuse `action: "dispose"` and a finding `action: "waive"`, in the single `id` form and in a `dispositions` batch, when the named finding is closed: verified in a later round, or waived with user approval and waiver text.
- Refuse with the form of a refused verification: the error names the finding's current status, says it is closed and directs no further disposal.
- Leave the record unchanged on a refusal. A batch that names a closed finding writes none of its entries, as the batch contract already requires.
- Assert the refusal for both review kinds, and that a passed review stays passed.
- State the rule in `docs/review.md`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `change-review`: an ADDED `A closed finding cannot be disposed again` requirement states the refusal, its scope over the single form, `waive` and the batch, the unchanged record and the repair path. The existing text does not cover it: the lifecycle requirement only lists the states, the batch requirement only requires atomic validation, and the closed-verification refusal governs a report, not a disposition.
- `review-documentation`: an ADDED requirement states that `docs/review.md` records the rule.

## Impact

- `lib/review/report.js`: one precondition in `disposeFinding`. The batch entry in `lib/tools/review.js` already validates every entry before it writes, so it does not change.
- `test/review-unit.test.mjs`, `test/review-draft.test.mjs`, `test/review-apply.test.mjs`, `test/review-doc.test.mjs`: the refusal for closed findings, the batch atomicity, the unchanged record and the repair path for a record readiness calls unclosed.
- `docs/review.md`: a paragraph below the disposition table states the closed-finding rule; the table itself is unchanged.
- Transitions the spec does not define (`deferred` or `rejected` to another non-blocking status, re-disposing a `fixed` finding) are unchanged and left to the owner.
