---
id: development/20260911-003-FEAT-list-collapse-all-kinds/root
type: note
graph: development/20260911-003-FEAT-list-collapse-all-kinds
title: Collapse support for all list kinds — plan and implementation record
description: 'Feature note: collapsible bullet/ordered/task lists with Markdown persistence per approved design design/20260911-001-FEAT-list-collapse-all-kinds (status: Open)'
tags:
    - feature
    - editor
    - ux
links:
    - node: design/20260911-001-FEAT-list-collapse-all-kinds/design
      context: Feature plan implements the approved design note
      relationships:
        - relates-to
---

Plan for the approved design (design/20260911-001-FEAT-list-collapse-all-kinds/design, persistence folded into scope): make bullet, ordered, and task list items collapsible via a chevron widget decoration, CSS to hide children of collapsed lists of every kind, and a Markdown round-trip representation (<!-- collapsed --> comment token on the item line) so collapsed state survives save/reload.

Task graph:
- implement-extension: list-collapse.ts plugin with widget decorations + collapse click handler (layer 0)
- persist-collapse-state: richText.ts Turndown export rule + markdownToHTML import DOM pass for the <!-- collapsed --> token (layer 1; independent of implement-extension, needed before integration tests)
- wire-and-styles: union into define-editor-extension.ts + chevron CSS + broadened child-hiding rule (depends on implement-extension)
- integration-tests: list-collapse.test.tsx + richText round-trip tests against the real editor (depends on wire-and-styles and persist-collapse-state)

Assumptions (verified by probes): getDocHTML emits native ul/li with data-list-kind/data-list-collapsable/data-list-checked; prosekit parseDOM reads data-list-collapsed on import; editorHTMLToMarkdown currently drops all list attrs.
Risks: markdown-it raw-HTML comment handling inside list items (documented fallback: literal text marker via inline rule); token idempotence guarded by round-trip tests.
Open questions: slash-menu entry (leaning no); newly-indented children default expanded.

## Implementation Summary (all tasks Done)

- frontend/src/components/editor/list-collapse.ts: defineListCollapse() — plugin with widget decorations on collapsible non-toggle lists (collapsible = childCount >= 2 and first child not a nested list, mirroring prosekit's defaultIsToggleable; toggle excluded). Chevron widget stamps its exact doc position (DOM closest() would resolve to the wrong ancestor list). Click handler dispatches setNodeAttribute(collapsed) via collapseClickTransaction; selection inside the list moves to the end of the item's own text (resolved against tr.doc). Decoration key includes collapse state so aria-expanded re-renders.
- frontend/src/richText.ts: stampCollapseTokens replaces li[data-list-collapsed] with a placeholder span (needs a text child — Turndown routes blank nodes to its blank rule without consulting custom rules) that the collapsedToken rule serializes as '<!-- collapsed --> '; applyCollapsedListTokens consumes the comment at the first meaningful node of the li or its first p (markdown-it renders tight items without p wrappers; whitespace text nodes skipped), trimming the following text so output is byte-stable.
- frontend/src/components/editor/define-editor-extension.ts: defineListCollapse() unioned in. frontend/src/styles.css: chevron styling (mask icons, aria-expanded states) + broadened child-hiding rule for all kinds.
- Validation: tsc --noEmit clean; full frontend suite 44 files / 388 tests passed (13 new in list-collapse.test.tsx).
- Manual check still worthwhile: click a chevron in the browser to confirm gutter spacing feels right; toggle the collapsed state of a task list item and reload to confirm persistence end-to-end.

## Follow-up fix (93fbfca)

Chevron rendered on its own line above the list (widget was a block sibling before the flat-list node). Moved the widget inside the item's first text block (pos+2) with a negative inline-start margin into the 1.5em marker gutter; falls back to a pre-list widget when the first child is not a text block. Verified: DOM probe shows the span inside the first p before the item text; 388 tests pass; tsc clean.

Chevron/marker overlap fix (253d2d4): collapsible non-toggle items now indent content to 3em (two gutter slots) — marker in slot 1, inline chevron (margin-inline-start: -1.5em) in slot 2 — so the triangle and dot sit side by side. Toggle lists excluded (their marker is the control). Full suite 388 tests green; frontend rebuilt.