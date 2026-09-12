---
id: development/20260911-002-FIX-tab-indent-list-items/root
type: note
graph: development/20260911-002-FIX-tab-indent-list-items
title: Tab does not indent list items in the rich text editor — fix stream
description: 'BUG: Tab did not indent list items in the rich text editor; the tab keymap now delegates to the list keymap inside lists (status: Resolved)'
tags:
    - fix
    - editor
    - ux
---

Reported issue: in the rich text editor, adding a list and pressing Tab on a list item did not indent it.

Root cause: prosekit's list keymap binds Tab to indentListCommand (and Shift-Tab to dedentListCommand), but this project's defineTabKeymap (frontend/src/components/editor/tab-key-keymap.ts) handled every Tab press: inside code blocks it returned false so the code-block keymap inserts a two-space indent; everywhere else it returned true, consuming the event so the list keymap never ran. That swallow was introduced to stop Tab from 'distorting the whole document' — with prosekit's flat-list model, indentListCommand falls back to $from.blockRange($to) outside lists and would wrap the following sibling block (even a document tail) into the list.

Fix decision: handleTab now tracks whether any ancestor in the selection head's chain is prosekit's flat 'list' node (schema node name 'list', verified against @prosekit/extensions list spec and prosemirror-flat-list's flatList group lookup). Inside a list it returns false, letting the list keymap's Tab binding indent the item; code-block check keeps priority over the list flag. Outside lists the swallow behavior is preserved, so the original distortion fix stays intact. Shift-Tab is untouched (our keymap never bound it), so dedent keeps working.

Priority verification: prosekit's keymapFacet reduces registrations with keymaps.map(keydownHandler).reverse(), so later-registered extensions run first; defineTabKeymap is registered after defineBasicExtension in define-editor-extension.ts, so returning false correctly falls through to the list keymap.

Tests: new frontend/src/components/editor/tab-key-keymap.test.tsx mounts the real editor via defineEditorExtension and presses keys through view.someProp('handleKeyDown'): Tab inside a list increases the item's nesting depth without changing text; Shift-Tab dedents after indents; Tab outside a list leaves the document unchanged; Tab below a list neither wraps the following block nor changes the doc (regression for the original distortion bug).

Changed files: frontend/src/components/editor/tab-key-keymap.ts, frontend/src/components/editor/tab-key-keymap.test.tsx (new).

Validation: npx tsc --noEmit -p tsconfig.json clean; vitest run full frontend suite 43 files / 375 tests passed.

Flow records: task tab-indent-in-list Done. Commit id to be recorded once the change is committed.