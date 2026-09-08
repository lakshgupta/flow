---
id: development/20260907-001-FEAT-command-taskfile-execution/frontend-command-execution
type: task
graph: development/20260907-001-FEAT-command-taskfile-execution
title: Wire command execution into the GUI
description: '''Remove creation guards, seeded body, context-menu Run section, editor task list + play icons, Output section (design: User Experience). Done: all three create entry points unguarded with seeded starter body; canvas context-menu Run section; right-rail editor pane with dedicated YAML textarea + CommandTasksPanel; thread/expanded mode now renders the same YAML textarea + tasks panel with play icons and live output (CommandTasksPanel gained onRunFinished -> refreshThreadDocument re-fetch so the persisted Output section lands in the panel after completion; dirty thread drafts win over server content). Evidence: npx vitest run 42 files / 345 tests ok incl. 5 ThreadPanels.command tests (textarea rendering, Output preservation on edit, tasks panel play button, run + refresh-on-completion, failure display); npx tsc --noEmit clean for all source (5 pre-existing errors confined to src/lib/api.test.ts, reproducible on the committed tree); go test ./... 13 packages ok'' (commit: f7d7fca)'
tags:
    - frontend
status: Done
links:
    - node: development/20260907-001-FEAT-command-taskfile-execution/http-api-runs
      context: GUI consumes the tasks/run/run-status endpoints
      relationships:
        - depends-on
---

Wire command execution into the frontend.

## Work
- Remove the three 'planned for future release' guards in App.tsx; seed starter Taskfile body on create.
- Canvas context menu: Run section listing tasks (fetched from /api/commands/{id}/tasks) for command nodes.
- Command node editor: dedicated plain-text Taskfile YAML textarea (the rich editor is not rendered for command nodes); task list rows with play icons dispatching POST run; Output section at the bottom streaming live from the run-status poll while running.
- Command parse/save errors surface via the existing mutation-error banner.

## Refinements (2026-09-07, user-directed)
- Taskfile YAML is written only in a dedicated textarea: docUtils commandBodyParts/commandTaskfileSection/commandBodyWithTaskfile split the body at the reserved '## Output' heading, show only the YAML in the textarea, and re-attach the persisted output verbatim on every edit so the composed body keeps the backend's canonical shape (yaml, blank line, heading, blank line, output).
- Output pane clears on run start: CommandTasksPanel swaps to a placeholder running state immediately, so each run replaces the pane content and past-run output is never displayed during a new run (backend WriteOutputSection already replaces the persisted section).
- Alignment CSS added for command-tasks-section: flex-centered task rows (play button, mono task name, right-aligned desc), refresh button, run-status badge row, and the monospace taskfile textarea.

## Acceptance Criteria
- All three create entry points create command nodes (vitest coverage replacing the guard tests).
- Context menu renders the Run section and dispatches run with the selected task name.
- Play icons dispatch per-task runs; Output section renders persisted output and live status.
- npx vitest run and npx tsc --noEmit pass.

## Evidence Strategy
Record vitest + tsc output; depends on http-api-runs.