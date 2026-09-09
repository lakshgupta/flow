---
id: development/20260908-005-FIX-context-menu-header-rows/fix-header-rows
type: task
graph: development/20260908-005-FIX-context-menu-header-rows
title: 'Fix header rows: icon first, label same row'
description: 'CSS fix: header label spans are inline-flex so icon + label share one row (icon first). Done: 20/20 GraphCanvasOverlayInteraction + DocumentEditorPane tests pass, npm test 360/360, tsc --noEmit clean. AC: Run and Node color headers render icon then text on one row in the node context menu; Properties-panel Node color header behaves the same. Evidence: vitest + tsc outputs recorded in validation task. (commit: bb3a18a)'
tags:
    - fix
    - frontend
status: Done
links:
    - node: development/20260908-005-FIX-context-menu-header-rows/fix-notes
      context: Task implements the root-cause fix recorded in the note
      relationships:
        - relates-to
---

Fix: header label spans are inline-flex (small gap) so the icon renders first and the label shares the row, in the node context menu (Run, Node color) and the Properties-panel Node color field header (.editor-field > span). Root cause: Tailwind preflight sets svg display block; the plain inline span broke the line between icon and text.

Acceptance criteria: the Run and Node color headers render icon then label on one row in the node context menu; the Properties-panel Node color header behaves the same; no other menu rows change layout.

Evidence: GraphCanvasOverlayInteraction.test.tsx + DocumentEditorPane.test.tsx 20/20 pass; full npm test 360/360; npx tsc --noEmit clean. Commit: bb3a18a.