---
id: development/20260907-002-FIX-sidebar-ux-and-taskfile-yaml/toc-backlink-reveal
type: task
graph: development/20260907-002-FIX-sidebar-ux-and-taskfile-yaml
title: Fix TOC back link to reveal the node's graph in the tree
description: 'Back link expands and scrolls the content tree to the open document''s graph (commit: f7d7fca)'
tags:
    - fix
    - frontend
status: Done
---

## Acceptance Criteria
- Clicking "Back to content tree" from the sidebar TOC returns to the content view with the open document's graph expanded (including ancestors) and its row scrolled into view.
- Verified by vitest: GraphTree revealGraphPath test asserts expansion, scrollIntoView target, and one-shot onGraphRevealed.

## Evidence Strategy
GraphTree.test.tsx reveal test + full vitest suite; tsc clean.