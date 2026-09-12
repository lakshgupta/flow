---
id: development/20260911-002-FIX-tab-indent-list-items/tab-indent-in-list
type: task
graph: development/20260911-002-FIX-tab-indent-list-items
title: Let Tab indent list items by delegating to the list keymap inside lists
description: 'Let Tab indent list items by delegating to the list keymap inside lists (status: Done, commit: 5e026e6)'
tags:
    - implementation
status: Done
links:
    - node: development/20260911-002-FIX-tab-indent-list-items/root
      context: Task tracks the fix recorded in the fix-stream note
      relationships:
        - relates-to
---

Change frontend/src/components/editor/tab-key-keymap.ts:

- Add a helper that walks the selection head's ancestor chain and returns true when any ancestor node is prosekit's flat 'list' node.
- In handleTab: if inside a list, return false so the list keymap's Tab: indentListCommand handles the press (indent the list item). The code-block check keeps priority (code blocks cannot contain lists, but the check stays first for clarity and safety).
- Keep returning true outside lists so Tab never wraps non-list blocks into lists (the original distortion bug stays fixed).
- Shift-Tab is untouched: the list keymap's dedent keeps working because our keymap does not bind it.

Acceptance Criteria:
- Pressing Tab with the caret inside a list item increases that item's indentation.
- Pressing Tab outside any list does not change the document (behavior preserved).
- Pressing Shift-Tab inside a list item dedents it (behavior preserved).
- Tab inside a code block still inserts the two-space indent (behavior preserved).

Evidence Strategy: new tab-key-keymap tests exercising the real keymap chain via a mounted prosekit editor (Tab indent, Shift-Tab dedent, no-op outside lists); npx tsc --noEmit clean; targeted vitest run green.