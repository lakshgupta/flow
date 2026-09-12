---
id: development/20260911-003-FEAT-list-collapse-all-kinds/persist-collapse-state
type: task
graph: development/20260911-003-FEAT-list-collapse-all-kinds
title: Persist collapsed state through the Markdown round-trip
description: 'richText.ts Turndown export + markdownToHTML import for the collapsed token; byte-stable over 3 round-trips (status: Done)'
tags:
    - implementation
    - editor
status: Done
---

Changes in frontend/src/richText.ts:

EXPORT (editorHTMLToMarkdown path):
- Add a Turndown rule (before the default list handling) matching li elements with attribute data-list-collapsed; replacement prefixes the token '<!-- collapsed -->' followed by a space to the item's serialized content. Compose with the existing listItemParagraph rule (paragraph content inside li is trimmed) and the task-checkbox rendering. Nested collapsed lists each emit their own token on their own item line. Items without the attribute emit no token. Note: prosekit's getDocHTML emits li.prosemirror-flat-list with data-list-* attrs for every list item (verified).

IMPORT (markdownToHTML path):
- After markdown.render(), run a DOM pass (template or document parse) that finds li elements whose first paragraph's first child is an HTML comment node with text 'collapsed'; remove the comment node and set data-list-collapsed on the li. prosekit's createParseDomRules then reads data-list-collapsed into attrs.collapsed on editor parse (verified). Only accept the token as the first node of the item's first paragraph; malformed or misplaced comments are ignored.

IDEMPOTENCE:
- Export must emit exactly one token per collapsed item regardless of prior round-trips; import must not leave residual comment text. Repeated save/load cycles must be byte-stable modulo existing normalizeMarkdownListSpacing behavior.

Acceptance Criteria:
- editorHTMLToMarkdown on a doc with a collapsed bullet/ordered/task/toggle item emits '- <!-- collapsed --> Item text' (ordered: '1. <!-- collapsed --> ...').
- markdownToHTML on such a line produces an li with data-list-collapsed and no visible comment text; the editor parses attrs.collapsed=true.
- Round-trip: load -> save -> load yields identical Markdown and identical collapsed attrs (idempotence).
- Expanded items never emit tokens; malformed comments are ignored.

Evidence Strategy: new round-trip unit tests in richText tests (pure functions, no editor mount needed for export/import); attrs parse verified in the integration test task via the real editor.