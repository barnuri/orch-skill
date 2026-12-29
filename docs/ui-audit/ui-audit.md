# UI Audit — orch-skill dashboard

Browser phase skipped: no browser/playwright-cli and no node_modules available in environment.

## Findings

### UI-001 NodeActions uses browser-native confirm popup
- category: accessibility
- severity: high
- confidence: confirmed (source)
- source: src/web/runs/NodeActions.tsx:27
- rule: frontend-guidelines.md "Dialogs & Popups"
- status: FIXED — replaced window.confirm default with ConfirmDialog (useConfirm). Test: src/web/runs/node-actions.test.tsx

### UI-002 RemindersPage uses raw checkbox inputs
- category: design-mismatch
- severity: medium
- confidence: probable
- source: src/web/pages/RemindersPage.tsx:86-87
- status: UNCHANGED (no Checkbox bank component usage; deferred)

### UI-003 RunLimitBanner uses raw number input
- category: design-mismatch
- severity: medium
- confidence: probable
- source: src/web/runs/RunLimitBanner.tsx:55
- status: UNCHANGED (deferred)
