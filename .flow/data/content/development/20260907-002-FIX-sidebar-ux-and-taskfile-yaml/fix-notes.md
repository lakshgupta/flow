---
id: development/20260907-002-FIX-sidebar-ux-and-taskfile-yaml/fix-notes
type: note
graph: development/20260907-002-FIX-sidebar-ux-and-taskfile-yaml
title: Sidebar UX and Taskfile YAML fixes
description: 'Fix stream — status: Resolved'
tags:
    - fix
links:
    - node: development/20260907-002-FIX-sidebar-ux-and-taskfile-yaml/toc-backlink-reveal
      context: Note records the back-link fix
      relationships:
        - maps-to
    - node: development/20260907-002-FIX-sidebar-ux-and-taskfile-yaml/color-submenu-clipping
      context: Note records the color submenu clipping fix
      relationships:
        - maps-to
    - node: development/20260907-002-FIX-sidebar-ux-and-taskfile-yaml/taskfile-yaml-thread-panel
      context: Note records the YAML corruption fix
      relationships:
        - maps-to
    - node: design/20260907-001-FEAT-command-taskfile-execution/design
      context: Issue 3 is a follow-up fix to the command-taskfile feature
      relationships:
        - relates-to
---

Fix stream for three user-reported issues found while exercising the command-node feature and general navigation.

## Issue 1 — TOC back link loses the graph position
Root cause: the sidebar TOC "Back to content tree" button only flipped the sidebar view; the content tree (kept mounted and hidden) retained whatever scroll position it had, so the user had to scroll back manually.
Fix: GraphTree accepts revealGraphPath/onGraphRevealed; App sets the reveal target to the open document's graph on back, GraphTree expands the graph and all ancestors and scrolls the row into view (double rAF, data-graph-path row attribute).

## Issue 2 — graph color options vertically clipped
Root cause: DropdownMenuSubContent (shadcn wrapper) rendered Radix SubContent inline without a Portal, so the submenu was clipped by the sidebar scroll container.
Fix: wrap DropdownMenuSubContent in DropdownMenuPrimitive.Portal, matching DropdownMenuContent.

## Issue 3 — Taskfile YAML corrupted when expanding a command node
Root cause: the thread/expanded center panel (EditableThreadDocumentPanel) still mounted the ProseKit rich editor for command documents; its markdown round-trip reformatted the YAML and autosave persisted the corruption. The right rail was fixed earlier but this second editor surface was missed.
Fix: command documents render the same dedicated Taskfile YAML textarea (commandTaskfileSection/commandBodyWithTaskfile) in the thread panel; the rich editor only mounts for non-command documents. Editor-ref save paths no-op safely when the textarea is used.

## Validation
- npx vitest run: 42 files / 342 tests pass (new: GraphTree reveal test, ThreadPanels.command.test.tsx x2).
- tsc --noEmit: no new errors (pre-existing api.test.ts errors only).
- npm run build passes.