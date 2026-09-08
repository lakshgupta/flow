---
id: development/20260907-001-FEAT-command-taskfile-execution/commit-record
type: note
graph: development/20260907-001-FEAT-command-taskfile-execution
title: 'Commit: command-Taskfile feature and companion fix streams'
description: 'Commit f7d7fca: scope, task-node mapping, validation status, and exclusions for the command-Taskfile work commit'
tags:
    - commit
links:
    - node: development/20260907-001-FEAT-command-taskfile-execution/plan
      context: Commit record enumerating this feature's Done tasks included in the commit
      relationships:
        - relates-to
    - node: development/20260907-002-FIX-sidebar-ux-and-taskfile-yaml/fix-notes
      context: Commit record mapping the sidebar-ux fix stream's Done tasks into the same commit
      relationships:
        - relates-to
    - node: development/20260907-003-FIX-backlog-command-ui-and-flow-init/validation
      context: Commit record mapping the backlog-UI fix stream's Done tasks into the same commit
      relationships:
        - relates-to
---

## Scope
Single commit carrying the completed 20260907-001-FEAT-command-taskfile-execution feature together with the completed fix streams 20260907-002-FIX-sidebar-ux-and-taskfile-yaml and 20260907-003-FIX-backlog-command-ui-and-flow-init. The streams share hunks in the same files (App.tsx, ThreadPanels.tsx, docUtils.ts, styles.css, GraphCanvasOverlayInteraction.tsx), so they ship as one commit instead of hand-split intermediate states.

## Task-node mapping (all Done at commit time)
- 001 feature: workspace-timeout-config, taskfile-runtime, cli-run-taskfile, http-api-runs, sse-run-streaming, frontend-command-execution, feature-validation, plus design/20260907-001/implement.
- 002 fixes: toc-backlink-reveal, color-submenu-clipping, taskfile-yaml-thread-panel.
- 003 fixes: fix-1-yaml-edit, fix-2-tab-key, fix-3-output-width, fix-4-manual-commands, fix-5-type-badge, fix-6-context-menu, fix-7-agents-init, fix-8-favorites-focus, validation.

## Validation
go test ./... (all 13 packages), frontend vitest 351/351 across 42 files, tsc --noEmit clean; manual smoke of flow run (parallel deps, failure propagation, legacy frontmatter nodes) recorded on feature-validation.

## Excluded
patch.py, a stray one-off script at the repo root unrelated to the work, was deleted rather than committed. No other exclusions.