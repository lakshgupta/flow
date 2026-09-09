---
id: development/20260908-005-FIX-context-menu-header-rows/fix-notes
type: note
graph: development/20260908-005-FIX-context-menu-header-rows
title: Context menu header rows stack icon above label
description: Icon and section label must share one row (Run, Node color); root cause + fix decision
tags:
    - fix
---

# Context menu headers: icon and label must share one row

Reported: right-clicking a canvas node shows the "Run" and "Node color"
section headers with the icon stacked above the text instead of sitting
on the same row, icon first.

## Root cause

Tailwind's preflight (activated by `@import "tailwindcss"` in
`frontend/src/styles.css`) sets `svg { display: block }`. The section
headers render `<span><Icon /> Label</span>`; that inner span is a plain
inline element, so the block-level svg breaks the line inside it and the
label lands on the next line.

## Fix decision

Do not add per-use flex utilities in three components. Instead, make the
header containers robust once in CSS:

- `.canvas-context-menu-header > span` becomes `display: inline-flex;`
  `align-items: center;` with a small gap, so icon and text always share
  one row regardless of svg display mode.
- `.editor-field span` (which already wraps the Properties-panel "Node
  color" header) gets the same treatment, keeping the existing typography.

Affected usages: GraphCanvasOverlayInteraction.tsx node menu ("Node
color", "Run" headers) and DocumentPropertiesPanel.tsx ("Node color").

## Validation

- `npx vitest run src/components/GraphCanvasOverlayInteraction.test.tsx`
  and `src/components/DocumentEditorPane.test.tsx` (mounts the
  properties panel) must pass unchanged.
- `npx tsc --noEmit` clean.