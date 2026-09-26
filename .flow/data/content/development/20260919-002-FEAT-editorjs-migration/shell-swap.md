---
id: development/20260919-002-FEAT-editorjs-migration/shell-swap
type: task
graph: development/20260919-002-FEAT-editorjs-migration
title: Swap RichTextEditor internals to Editor.js shell
description: 'Swap RichTextEditor internals to Editor.js shell — DONE (commit pending): 7/7 shell tests green, tsc clean, all 6 mount points untouched'
tags:
    - implementation
    - shell
status: Done
links:
    - node: development/20260919-002-FEAT-editorjs-migration/codec-core
      context: Shell consumes markdownToBlocks/blocksToMarkdown from the codec
      relationships:
        - depends-on
---

# Swap RichTextEditor internals to Editor.js shell

Replace the internals of `frontend/src/components/editor/RichTextEditor.tsx` with an Editor.js instance while keeping `RichTextEditorProps` and `RichTextEditorHandle` byte-identical. Wire: `value` → `markdownToBlocks` → `editor.render` only when the incoming markdown differs from last-saved (existing push detection); `onChange` → `blocksToMarkdown` → existing debounce autosave path; `getMarkdown()` returns last-good markdown if save fails (durability contract); placeholder, ariaLabel, className, documentPath, scroll/search props honored or stubbed per design until their tasks land. The 6 mount points (HomeSurface, DocumentEditorPane ×2, ThreadPanels ×3, RightSidebarPanel) must need zero edits.

**Acceptance Criteria**
- All 6 mount-point files show no diff for this task.
- Adapted component tests pass: mount, type → onChange markdown emitted, getMarkdown() returns saved content, external value push re-renders, placeholder shows when empty.
- `tsc --noEmit` clean; no prosekit imports remain in RichTextEditor.tsx.

**Evidence Strategy**
- `cd frontend && npx vitest run src/components/editor/RichTextEditor.test.tsx` (and focus/shortcuts suites) green; `npx tsc --noEmit` clean; mount-point diff check via `git status` recorded in task body.
