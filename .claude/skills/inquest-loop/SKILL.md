---
name: inquest-loop
description: Build-verify loop for INQUEST work. Use for every unit of UI work in web/ (implement, check, screenshot, critique, fix) and for backend work in packages/core and evidence-api (implement, test, check fixtures, commit).
---

# INQUEST build-verify loop

## UI work (web/)

For each unit of UI work (one screen or one component state):

1. **Implement** the smallest complete slice.
2. **Check:** run typecheck, lint and tests (`pnpm typecheck`, `pnpm --filter @inquest/web lint`,
   `pnpm test`). Fix failures before going on.
3. **Screenshot:** start the app and take Playwright screenshots at 1440px and 390px wide, plus one at
   1440px with `prefers-reduced-motion: reduce`. Save them under the session scratchpad, not in the repo.
4. **Critique** the screenshots against the `inquest-design` skill. List concrete problems under:
   hierarchy, spacing, contrast, generic tells, copy, motion. "Looks fine" is not a critique.
5. **Fix** the top problems. Repeat from step 2.
6. **Stop** after 3 iterations, or earlier when the critique finds nothing material. Record the outcome
   (what was tried, kept, rejected) in `web/DESIGN_NOTES.md` and commit.

## Backend work (packages/core, evidence-api, fixtures)

1. Implement.
2. Test: `pnpm typecheck && pnpm test`.
3. Check fixtures: `pnpm fixtures:check`, and confirm real-estate fixtures are byte-identical
   (`git diff --exit-code -- fixtures/packs fixtures/report_*.json fixtures/report.schema.json fixtures/vectors`).
4. Commit.

## Standing rules

- Never create or edit anything in `publisher/`, `cli/`, `programs/`, `tests/gate/` or
  `scripts/setup-sas.ts`.
- Commit as Cephei18, in small steps. No `Co-Authored-By` or "Generated with" lines.
- TypeScript only.
- All existing tests pass at every commit. Known exception on Windows: `publisher/test/litesvm.test.ts`
  cannot load (litesvm has no Windows native binding); it is environmental and not ours to change.
