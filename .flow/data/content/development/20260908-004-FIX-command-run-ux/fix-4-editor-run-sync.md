---
id: development/20260908-004-FIX-command-run-ux/fix-4-editor-run-sync
type: task
graph: development/20260908-004-FIX-command-run-ux
title: 'Run the saved Taskfile the user sees: flush edits before run and compose body on edit'
description: '''AC: runs execute the YAML visible in the editor (flush-before-run ordering test); YAML edits preserve the Output section (composition tests); mid-edit block loss keeps previous Taskfile'' (commit: 7e3f6be)'
tags:
    - fix
status: Done
---

## Result

Command nodes now execute exactly the Taskfile the user sees in the editor.

## Root causes (two independent sync gaps)

1. **Run vs. saved file race.** Runs read the on-disk Markdown, but editor changes emit on a 100 ms debounce (`DOC_CHANGE_EMIT_DELAY_MS`) and autosave is debounced or idle-gated. A run clicked right after typing executed the previous save — the user's trailing `g` in "testing" never reached the go-task engine.
2. **Never-composed body.** Both command editors render only the fenced yaml block and stored the editor value verbatim as the body: `commandBodyWithTaskfile` was imported-but-dead, YAML edits silently dropped the persisted `## Output` section, and the disk shape drifted from the composed shape the run path expects.

## Fixes

- **`docUtils.ts`** — new `commandBodyFromEditorDraft(editorValue, previousBody)`: recomposes the body from the draft's fenced YAML plus the previous body's Output section (preserved verbatim). If the draft transiently loses its fenced block mid-edit, the previous Taskfile is kept so an in-progress edit cannot gut the runnable file.
- **`CommandTasksPanel.tsx`** — new `beforeRun?: () => Promise<void>` prop, awaited before `startCommandRun`.
- **`ThreadPanels.tsx`** — command editor onChange now saves `commandBodyFromEditorDraft(value, formState.body)`; the tasks panel gets `beforeRun={actions.flushPendingSaves}`.
- **`DocumentEditorPane.tsx`** — same composition in the right-rail editor; `beforeRun` wired via `DocumentEditorPaneActions.flushPendingSaves`.
- **`useThreadPanelActions` / `useRightRailDocumentActions` / `App.tsx`** — new `flushPendingSaves` action backed by the existing `flushAllPendingSaves()` teardown machinery (syncs live editor bodies from all registered editors, clears autosave timers, awaits the serialized PUT); the canvas context-menu run path also awaits it before POSTing the run.

## Acceptance criteria

- Runs execute the YAML visible in the editor: proven by the flush-ordering test that gates the flush promise and asserts `startCommandRun` fires only after the flush resolves.
- YAML edits preserve the persisted Output section: proven by the composition tests (verbatim Output carry-over).
- A mid-edit draft that loses its fenced block keeps the previous Taskfile: proven by the draft-guard test.

## Tests (3 new, plus mock updates)

- `docUtils.test.ts`: composition preserves Output verbatim and parses; empty/block-less draft keeps the previous Taskfile.
- `ThreadPanels.command.test.tsx`: "flushes pending editor saves before starting a run".
- Existing suites updated for the new required `flushPendingSaves` action in both test mocks.

## Validation

- `npm test`: 360/360 (one pre-existing timing flake under full-suite load passed on immediate re-run; targeted file re-run 14/14).
- `tsc --noEmit`: clean. `go test ./...`: all packages ok (no backend changes).