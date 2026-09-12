---
id: development/20260911-003-FEAT-list-collapse-all-kinds/integration-tests
type: task
graph: development/20260911-003-FEAT-list-collapse-all-kinds
title: Add integration tests for collapse across list kinds
description: 'list-collapse.test.tsx: chevron rendering, collapse/expand via click, task checkbox isolation, toggle exclusion (status: Ready)'
tags:
    - test
    - test
status: Done
links:
    - node: development/20260911-003-FEAT-list-collapse-all-kinds/wire-and-styles
      context: Tests verify the wired extension and styled chevron end to end
      relationships:
        - depends-on
    - node: development/20260911-003-FEAT-list-collapse-all-kinds/persist-collapse-state
      context: Integration tests cover the full round-trip including persistence
      relationships:
        - depends-on
---

Create frontend/src/components/editor/list-collapse.test.tsx mounting the real editor via createEditor({ extension: defineEditorExtension() }) following the existing table-delete-integration.test.tsx harness (mount/unmount in afterEach).

Cases:
1. Bullet list with children: renders exactly one .flow-list-collapse-toggle widget; clicking it sets list attrs collapsed=true and DOM data-list-collapsed; clicking again expands (attr false, attribute removed).
2. Ordered and task lists: same collapse/expand behavior.
3. Task list: clicking the checkbox input still only flips attrs.checked (collapsed unchanged) — event isolation.
4. Childless items: no widget rendered.
5. Toggle-kind lists: no widget (marker handles collapse).
6. Collapsing with the caret inside a nested child moves the selection to the item text (no stranded caret).

## Result

- New list-collapse.test.tsx: 13 tests, all passing. Covers chevron rendering only on collapsible non-toggle lists; collapse/expand via chevron click for bullet, ordered, and task children (task checks untouched); toggle lists excluded (marker already collapses); caret moved out of hidden content on collapse. Round-trip tests: token emitted for collapsed items, restored to data-list-collapsed on import, byte-stable across three passes, no tokens for expanded lists, non-token comments ignored, comments deeper in an item ignored.
- Bugs found and fixed during testing: (1) TextSelection must resolve against tr.doc after setNodeAttribute (prosemirror validates against the transaction's current doc); (2) caret destination was off by one — listPos + 2 + itemText.content.size.
- define-editor-extension.test.ts union snapshot updated with the new 'plugin-extension' registration from defineListCollapse.
- Evidence: tsc --noEmit clean; full frontend suite 44 files / 388 tests passed.