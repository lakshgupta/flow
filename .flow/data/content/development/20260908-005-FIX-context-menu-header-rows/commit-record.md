---
id: development/20260908-005-FIX-context-menu-header-rows/commit-record
type: note
graph: development/20260908-005-FIX-context-menu-header-rows
title: Commit record — context-menu header rows
description: Commit scope, task mapping, validation, and exclusions for the header-row fix commit
tags:
    - commit
links:
    - node: development/20260908-005-FIX-context-menu-header-rows/fix-notes
      context: Commit record for the header-row fix stream
      relationships:
        - relates-to
---

# Commit record — context-menu header rows

## Scope

Single fix: section headers in the node context menu ("Run", "Node color")
and the Properties-panel "Node color" field header rendered the icon
stacked above the label. Header label spans are now inline-flex so the
icon comes first and the label sits on the same row. One file:
`frontend/src/styles.css` (two scoped rules).

## Task mapping

- fix-header-rows → the CSS fix + this commit
- validation → vitest (GraphCanvasOverlayInteraction + DocumentEditorPane
  20/20), full npm test 360/360, tsc --noEmit clean — run before committing

## Exclusions

`.flow/data/content/manual/flow_logo_linux-2.md`, `gui.md`, and
`sample-command.md` remain uncommitted incidental editor artifacts.