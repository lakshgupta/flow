---
id: home
type: home
title: Home
---

## Backlog

- New features
- Fix
- Tagging
    - ability to add a tag using `#` trigger. typing `#` and typing without any space should show user options to select an already used tags or type in a new one fully. the tag could be added anywhere in the page.
    - deleting a tag should delete it from the memory of the app in case it was the last of it's kind. for example, if there is no longer a tag name 'test' in any of the page then the `#` trigger should not show `test` as an option to select.
- Search
    - simplify the global search option. I would still like to be able to search with either or and condition with the title, tags, description or content. Is there a way to use a single search bar instead of multiple as used currently?//
    - Is there a way to combine the graph local title search with the global search? currently there are 2 search bars visible when graph view is open which seems unintuitive.

## Thinking

- Command node
    - finish implementing command type of nodes

## Shipped

- 2026-09-06 — PDF export is reachable from every designed entry point: node right-click context menu, editor header printer button, content-tree menus, and canvas multi-select toolbar (completes the v1 scope of design/20260822-006-FEAT-pdf-export; see development/20260906-002-FIX-pdf-export-entrypoints).
- 2026-09-06 — Settings Workspaces panel supports multi-select with bulk de-register via an Action menu; the edge-violations panel closes by toggling its sidebar icon instead of a header close button; command-type node creation is guarded with a planned-for-future-release notice.
- 2026-09-06 — Node edits made in the UI persist to backend files on every teardown path: node close, expand toggles, tab switches, canvas overlay unmount, graph rename/delete, and GUI stop (see development/20260906-001-FIX-ui-node-save-sync).
- 2026-08-24 — Table of contents entries render plain text (no raw markup) and indent by relative nesting depth (7a3f00a).
- 2026-08-24 — Document properties list only directional incoming links; outbound children no longer appear as backlinks (61409db).
