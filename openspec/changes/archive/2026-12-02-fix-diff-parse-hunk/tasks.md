# Tasks

## 1. Tighten the file boundary

- [x] 1.1 Recognize `+++ ` as a file header only after a `diff --git` line.
- [x] 1.2 Comment why content lines cannot be file headers.

## 2. Guard the parser

- [x] 2.1 Add a one-file diff whose added lines include `+++ …` and assert every added line is kept.
- [x] 2.2 Add a two-file diff and assert each file keeps its own added lines.
- [x] 2.3 Confirm both assertions fail against the previous header check.
- [x] 2.4 Reject a non-empty diff that carries no `diff --git` line, and keep an empty diff reporting the new-code check as not applicable.
- [x] 2.5 Add a headerless-diff rejection case and a hunk-disarm case, and confirm both fail against the previous parser.

## 3. Verify

- [x] 3.1 Run `node --test test/coverage-gate.test.mjs` — 25/25 pass.
- [x] 3.2 Run `npm run verify` on Node 24 — 1435 pass, 0 fail; the coverage gate reports no violations.
