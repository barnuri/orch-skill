# UI Audit — orch-skill dashboard

Browser phase skipped: no browser/playwright-cli and no node_modules available in environment (bun install cannot resolve the lockfile, which is version 2, and there is no network). Audit is source-only; every finding below is `confirmed` from source (`file:line`) unless noted.

## Fix statuses

Status values: `FIXED` (change committed + regression test added), `IMPROVED`, `UNCHANGED`, `REGRESSED`.

| id | severity | category | status | test |
|----|----------|----------|--------|------|
| UI-001 | high | accessibility | FIXED | src/web/runs/node-actions.test.tsx |
| UI-002 | medium | design-mismatch | FIXED | src/web/components/components.test.tsx |
| UI-003 | medium | design-mismatch | FIXED | src/web/components/components.test.tsx |
| UI-004 | medium | design-mismatch | FIXED | src/web/runs/run-parallel.test.tsx |
| UI-005 | medium | design-mismatch | FIXED | src/web/pages/sandbox/workers-card.test.tsx |
| UI-006 | medium | design-mismatch | FIXED | src/web/pages/settings-form.test.tsx |
| UI-007 | medium | design-mismatch | FIXED | src/web/pages/profile-form.test.tsx |
| UI-008 | medium | design-mismatch | FIXED | src/web/pages/sandbox/results-page.test.tsx |

## Findings

### UI-001 NodeActions uses browser-native confirm popup
- category: accessibility
- severity: high
- confidence: confirmed (source)
- source: src/web/runs/NodeActions.tsx:27 (prior `window.confirm` default)
- rule: frontend-guidelines.md "Dialogs & Popups" / taste.md custom controls rule 2
- route: /runs/[id]
- status: FIXED — `confirmStop` default now goes through `useConfirm()`/`ConfirmDialog`; destructive Stop button keeps danger styling; regression test added. Committed on this branch.

### UI-002 RemindersPage uses raw checkbox inputs
- category: design-mismatch
- severity: medium
- confidence: confirmed (source)
- source: src/web/pages/RemindersPage.tsx:86-87 (two `<input type="checkbox">`)
- rule: frontend-guidelines.md "Custom controls, no browser defaults" / taste.md rule 1
- route: /reminders
- status: FIXED — replaced with the bank `Checkbox` component (label + visually-kept native input). Test covers label, checked state, and change reporting.

### UI-003 RunLimitBanner uses a raw number input
- category: design-mismatch
- severity: medium
- confidence: confirmed (source)
- source: src/web/runs/RunLimitBanner.tsx:55 (`<input type="number">`)
- rule: frontend-guidelines.md "Custom controls, no browser defaults" / taste.md rule 1
- route: /runs/[id]
- status: FIXED — replaced with the bank `NumberInput` component (new bank file `src/web/components/NumberInput.tsx`). Test covers type=number and change reporting. Same change also added `RangeInput.tsx` and exports both from `src/web/components/index.ts`.

### UI-004 RunParallel uses a raw number input
- category: design-mismatch
- severity: medium
- confidence: confirmed (source)
- source: src/web/runs/RunParallel.tsx:56 (`<input type="number">` with min/max/step/aria-invalid)
- rule: frontend-guidelines.md "Custom controls, no browser defaults" / taste.md rule 1
- route: /runs/[id] (parallel cap menu)
- status: FIXED — replaced with `NumberInput` (keeps `aria-label`, `aria-invalid`, min/max/step via rest props; `label` omitted because the wrapping `<label>` supplies the accessible name). Regression test renders the menu and asserts the spinbutton is present and reports typed values.

### UI-005 WorkersCard uses a raw number input
- category: design-mismatch
- severity: medium
- confidence: confirmed (source)
- source: src/web/pages/sandbox/WorkersCard.tsx:64 (`<input type="number" min=1 max={MAX_WORKERS}>`)
- rule: frontend-guidelines.md "Custom controls, no browser defaults" / taste.md rule 1
- route: /sandbox (setup card)
- status: FIXED — replaced with `NumberInput` (`value={String(value)}`, onChange parses back to number; wrapping `<label>` supplies the accessible name). Regression test asserts the spinbutton and typed-value reporting.

### UI-006 SettingsForm uses raw number inputs
- category: design-mismatch
- severity: medium
- confidence: confirmed (source)
- source: src/web/pages/SettingsForm.tsx:74-86 (`<input type="number">` inside the `Field` wrapper for retention_days, budget_threshold, max_nodes)
- rule: frontend-guidelines.md "Custom controls, no browser defaults" / taste.md rule 1
- route: /settings
- status: FIXED — replaced each with `NumberInput` (`id` + `aria-invalid` from `Field`, no `label` because `Field` renders the label; value/onChange stay strings). Regression test renders a number field row and asserts the spinbutton reports typed values.

### UI-007 ProfileForm uses a raw number input
- category: design-mismatch
- severity: medium
- confidence: confirmed (source)
- source: src/web/pages/ProfileForm.tsx:402-418 (`<input type="number" min=1 max=10>` for Priority)
- rule: frontend-guidelines.md "Custom controls, no browser defaults" / taste.md rule 1
- route: /profiles
- status: FIXED — replaced with `NumberInput` (`id` + `aria-invalid` from `Field`, min/max/step, string value). Regression test asserts the spinbutton and typed-value reporting.

### UI-008 ResultsPage uses raw date inputs
- category: design-mismatch
- severity: medium
- confidence: confirmed (source)
- source: src/web/pages/sandbox/ResultsPage.tsx:93 and :101 (`<input type="date">` From/To filters)
- rule: frontend-guidelines.md "Custom controls, no browser defaults" / taste.md rule 1
- route: /sandbox/results
- status: FIXED — added bank component `src/web/components/DateInput.tsx` (native `<input type="date">` kept in the DOM, optional label) and used it for both filters. Regression test asserts type=date and typed-value reporting.

## Deferred findings (not fixed)

These are real source-level deviations but were left unchanged to keep this change reviewable and testable without a browser. Listed here for a person to pick up.

- UI-D001 Raw file inputs (`<input type="file">`): `src/web/chats/WorkspacePanel.tsx:149`, `src/web/chats/Composer.tsx:361`, `src/web/pages/sandbox/RankingCard.tsx:118`. WorkspacePanel and Composer keep the input visually hidden and trigger it from a bank `Button`, which the custom-controls rule permits when a labeled trigger exists; RankingCard's visible file input needs a bank file-picker component before replacement.
- UI-D002 `<details>` elements used as custom disclosures (e.g. `src/web/runs/RunParallel.tsx:44`, `src/web/chats/PauseHistory.tsx:13`, `src/web/runs/NodePanel.tsx:279`). The `Disclosure` bank component exists; migrating each is a separate styling task, not a behavioral defect.

## Notes
- No screenshots/probes: browser phase skipped (see top). All confidences are source-confirmed.
- Bonus fixes already in the working tree from the prior attempt: `src/web/chats/ConversationView.tsx` (`<input type="range">` → `RangeInput`) and `src/web/pages/sandbox/NeedsYouTab.tsx` (`<input type="number">` → `NumberInput`).
- Verification: lint/typecheck/tests could not be executed here (no network, no node_modules, no tsc). All changed files were syntax-checked with `bun build` (transpile-only). Re-run `bun scripts/typecheck.ts`, `bunx oxlint src`, `bun skills/orch/tests/run.ts --changed` and `bun test <changed web test files>` once dependencies are installed.
