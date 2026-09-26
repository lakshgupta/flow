---
id: development/20260919-002-FEAT-editorjs-migration/search-highlight
type: task
graph: development/20260919-002-FEAT-editorjs-migration
title: Port search highlight to DOM pass
description: 'Search highlight — DONE (commit pending): DOM-pass highlighter (case-insensitive, wrapping current-match index, chrome-excluded), getSearchCount from pass count, clears on query change without model mutation; 7/7 tests green, tsc clean'
tags:
    - implementation
    - search
status: Done
links:
    - node: development/20260919-002-FEAT-editorjs-migration/shell-swap
      context: DOM highlight pass runs over the shell's rendered blocks
      relationships:
        - depends-on
---

# Port search highlight to DOM pass

Reimplement search highlighting without ProseMirror decorations: after each render/update, walk the editor's rendered block DOM, wrap case-insensitive matches of `searchQuery` in highlight marks, and clear/reapply on query or content change. `getSearchCount()` and `searchIndex` (active-match scrolling) semantics match current behavior as consumed by App.tsx (lines ~813-819).

**Acceptance Criteria**
- Component test: given content with N case-insensitive matches, `getSearchCount()` returns N; changing `searchQuery` re-highlights; clearing the query removes all highlights.
- Highlight pass never mutates the document model or triggers autosave (verify onChange not fired by highlight-only updates).

**Evidence Strategy**
- New `RichTextEditor.search.test.tsx` green; existing search consumers' tests pass; `npx tsc --noEmit` clean.
