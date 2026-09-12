---
id: development/20260911-003-FEAT-list-collapse-all-kinds/implement-extension
type: task
graph: development/20260911-003-FEAT-list-collapse-all-kinds
title: Implement list-collapse plugin with chevron widget decorations
description: 'Create frontend/src/components/editor/list-collapse.ts: widget decoration plugin + collapse click handler (status: Done)'
tags:
    - implementation
    - editor
status: Done
---

Create frontend/src/components/editor/list-collapse.ts exporting defineListCollapse(): PlainExtension.

- ProseMirror Plugin with props.decorations: on each doc change, scan the document for collapsible list nodes — node.type.name === 'list', attrs.kind !== 'toggle', childCount >= 2, first child not a nested list (mirrors prosekit's defaultIsToggleable minus the toggle-kind requirement). Build a DecorationSet of widget decorations at the start position of each collapsible list node.
- The widget is a span.flow-list-collapse-toggle with contenteditable=false and aria-expanded reflecting attrs.collapsed; it must mapDecorations across transactions for efficiency (rebuild on doc changes that touch lists).
- Widget click flow: on mousedown preventDefault (keep caret/selection); on click, resolve the ancestor .prosemirror-flat-list element via view.posAtDOM, read the list node and position, dispatch view.state.tr.setNodeAttribute(pos, 'collapsed', !node.attrs.collapsed) with a safe-selection fixup: if the current selection head is inside the list's range, set a TextSelection on the list's first paragraph text (reusing prosekit's exported setSafeSelection is acceptable if its behavior matches).
- Export helpers pure enough to unit-test: isCollapsibleListNode(node) and a pure click-state computation if practical.

Acceptance Criteria:
- list-collapse.ts compiles and exports defineListCollapse plus isCollapsibleListNode.
- Decoration scan marks exactly the collapsible, non-toggle list nodes.

Evidence Strategy: tsc --noEmit clean; unit assertions in list-collapse.test.tsx (next task) exercise the plugin through a mounted editor.