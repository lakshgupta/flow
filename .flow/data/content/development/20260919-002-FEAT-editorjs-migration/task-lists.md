---
id: development/20260919-002-FEAT-editorjs-migration/task-lists
type: task
graph: development/20260919-002-FEAT-editorjs-migration
title: Implement nested task lists
description: 'Nested task lists — DONE (commit pending): local NestedChecklist with checkboxes at any depth, Tab/Shift+Tab indent-outdent, Enter sibling, checked-state round-trip via codec; 6/6 tool tests green, tsc clean'
tags:
    - implementation
    - lists
status: Done
links:
    - node: development/20260919-002-FEAT-editorjs-migration/shell-swap
      context: Nested task list tool mounts in the swapped shell and extends the codec
      relationships:
        - depends-on
---

# Implement nested task lists

Fork/extend `@editorjs/nested-list` into a local `NestedTaskList` tool (`frontend/src/components/editor/blocktools/`) supporting checkbox items at any nesting depth (per user decision in the design note). Extend the codec: markdown task-list AST (`listItem.checked`) ↔ checklist block data with nesting. Ensure bullet lists, ordered lists, and checklists share nesting semantics and that `tab`/`shift-tab` indent/outdent works inside list items.

**Acceptance Criteria**
- Codec round-trips 3-level nested task lists including checked/unchecked states.
- In-editor: creating a checklist, nesting items with tab, checking/unchecking, and saving produces markdown task-list syntax with correct indentation and checked state.
- No regression in plain nested bullet/ordered list round-trips (codec suite still green).

**Evidence Strategy**
- Extended codec tests green; editor round-trip captured in a component test; `npx vitest run src/blockEditor src/components/editor` and `npx tsc --noEmit` clean.
