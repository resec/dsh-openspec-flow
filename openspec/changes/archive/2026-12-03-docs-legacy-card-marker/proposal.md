# Name the legacy-card migration marker in the requirement body

## Why

The requirement `Legacy cards remain readable after the shared-root upgrade` says the reader returns legacy cards "until the record is copied", and its scenario `A removed shared record does not resurrect legacy cards` turns on a migration marker that the body never mentions. Reading only the body, a removed shared record looks like "no shared record exists", so the fallback would apply again; the shipped reader does the opposite. The marker, where it is written and what it suppresses exist only in the scenario, so a reader of the body and a reader of the scenario reach different answers.

## What Changes

- The requirement body names the migration marker: a `.migrated/<record name>` marker under the shared root ends the legacy fallback.
- No token is added to the requirement beyond that sentence; the description stays under the 500-character limit.
- No scenario changes. The scenarios, `docs/review.md` and the shipped reader already agree.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `review-cards`: the legacy-card requirement states the migration marker that ends the legacy fallback, so the body and the `A removed shared record does not resurrect legacy cards` scenario share one rule.

## Impact

- `openspec/specs/review-cards/spec.md`: through the delta.
- `test/review-cards.test.mjs`: a new assertion guards the body against losing the marker sentence.
- No code change: `lib/review/store.js` already writes `<shared root>/.migrated/<record name>` when it copies a legacy record, and `lib/review/settings.js` already skips legacy cards once the record or its marker exists. `docs/review.md` already documents both.
