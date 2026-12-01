# Tasks

## 1. Read the values from the implementation

- [x] 1.1 Import `MAX_REQUIREMENT_DESCRIPTION`, read the `waitMinutes` bound from the settings diagnostic, and read the `extend` bound from the argument check.
- [x] 1.2 Build an apply brief and read the three base source lines and the `validation: … (N issues)` format from it.
- [x] 1.3 Read the stale-notice field names from the watch code that assigns them, after the review settings moved to profiles and a stale round became a blocked report instead of a closed one.
- [x] 1.4 Submit a finding that names another change and read the report field the refusal points at.

## 2. Compare the document with those values

- [x] 2.1 Compare the document's length limit, both `waitMinutes` bounds on the profile rows the entries name, the `minutes` bound, the four base sources, the `validation:` line, the stale-notice fields, and the cross-change field in `checkDocument`.
- [x] 2.2 Drop the literal `500 字符上限` and the literal stale-round fields from the assertions they were pinned in.
- [x] 2.3 Add a negative case that raises each bound and expects `checkDocument` to report the stale value by name.

- [x] 2.4 Record the selector change: importing `lib/review/brief.js` makes `test/affected-tests.test.mjs` select this file, so four expected lists gain `test/review-doc.test.mjs` next to `test/review-apply.test.mjs`.

## 3. Verify

- [x] 3.1 Confirm the new test fails when the code moves: set the length constant to 600 and the `extend` bound to 20 and run `node --test test/review-doc.test.mjs` (3 failures); the same run against the previous test file passes 26/26.
- [x] 3.2 Confirm the new test fails when the document moves: change `500` to `501` and `1–15` to `1–20` in `docs/review.md` and run `node --test test/review-doc.test.mjs` (`stale requirement length limit: 501, expected 500`, `stale extend bound: 1–20, expected 1–15`).
- [x] 3.3 Run `npm run openspec:check`, `npm run check:requirement-length`, `npm run check:skills`, `npm run check:pr` and `npm run verify`.
