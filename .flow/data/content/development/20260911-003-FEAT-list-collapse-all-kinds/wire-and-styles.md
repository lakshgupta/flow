---
id: development/20260911-003-FEAT-list-collapse-all-kinds/wire-and-styles
type: task
graph: development/20260911-003-FEAT-list-collapse-all-kinds
title: Wire extension into editor and add collapse CSS
description: 'Union defineListCollapse into defineEditorExtension; chevron CSS + broadened child-hiding rule in styles.css (status: Done)'
tags:
    - implementation
    - editor
status: Done
links:
    - node: development/20260911-003-FEAT-list-collapse-all-kinds/implement-extension
      context: Wiring and CSS require the extension module to exist
      relationships:
        - depends-on
---

Changes:
- frontend/src/components/editor/define-editor-extension.ts: import defineListCollapse from './list-collapse' and union it (order: near the list keymap union member is fine; it adds plugins only).
- frontend/src/styles.css: style .flow-list-collapse-toggle (inline-block, contenteditable=false already in DOM, width/height ~1em, muted color var(--muted-foreground), pointer cursor, hover -> var(--foreground), glyph via aria-expanded attr selectors: [aria-expanded='true'] shows an open chevron (down), [aria-expanded='false'] shows closed (right) using inline SVG masks or CSS borders).
- Add broadened hiding rule: .prosemirror-flat-list[data-list-collapsable][data-list-collapsed] > .list-content > :nth-child(n+2) { display: none; } placed near the thread-panel list styles or a general list section so both editor contexts get it.

Acceptance Criteria:
- defineEditorExtension() includes the collapse plugin without changing existing extension behavior.
- CSS rule hides children for collapsed lists of any kind when the DOM attrs are present.

Evidence Strategy: typecheck clean; integration tests (next task) assert the DOM attribute flip; visual verification in the built app for the chevron appearance.