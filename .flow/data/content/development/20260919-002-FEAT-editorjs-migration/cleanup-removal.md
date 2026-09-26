---
id: development/20260919-002-FEAT-editorjs-migration/cleanup-removal
type: task
graph: development/20260919-002-FEAT-editorjs-migration
title: Remove ProseKit, turndown, and legacy editor modules
description: 'Remove ProseKit, turndown, and legacy editor modules — DONE: prosekit/turndown absent from src+package.json, npm ls empty, full vitest 329/329, tsc clean'
tags:
    - cleanup
    - removal
status: Done
links:
    - node: development/20260919-002-FEAT-editorjs-migration/blocktools
      context: Removal only after all replacement features validated
      relationships:
        - depends-on
    - node: development/20260919-002-FEAT-editorjs-migration/task-lists
      context: Removal only after nested task lists validated
      relationships:
        - depends-on
    - node: development/20260919-002-FEAT-editorjs-migration/search-highlight
      context: Removal only after search highlight validated
      relationships:
        - depends-on
---

# Remove ProseKit, turndown, and legacy editor modules

Delete the ProseKit-era code and dependencies once the new editor passes validation: `define-editor-extension.ts`, `define-editor-highlight.ts`, `search-highlight.ts` (ProseMirror plugin), keymap modules, `prosekit` + `turndown` from package.json, and the investigation scratch files. `richText.ts` keeps only what remaining code (codec, preview renderers) needs.

**Acceptance Criteria**
- `grep -r "prosekit\|turndown" frontend/src frontend/package.json` returns no hits outside changelog-like docs.
- Deleted modules have no remaining importers; `npx tsc --noEmit` clean; full `npm test` green.
- `npm ls prosekit turndown` shows nothing; no orphaned CSS imports in RichTextEditor.tsx.

**Evidence**
- `grep -rn "prosekit\|turndown" src package.json` → no hits.
- `grep -nE "prosemirror|prosekit|turndown|@tiptap" package.json` → none.
- `npm ls prosekit turndown` → empty.
- Scratch files `richText.scratch.test.ts` / `richText.ground-truth.test.ts` → absent.
- `npx tsc --noEmit` → clean (no output).
- `npx vitest run` → 32 files passed, 329/329 tests passed.

**Follow-up (completed in this run)**
- Restored the ProseKit-era trailing-newline contract in the Editor.js shell (the migration had dropped it; `editorHTMLToMarkdown` historically returned `<md>\n`). Reverted `withTrailingNewline` removal and updated the shell tests instead.
- Added the shared editor test double `frontend/src/test/editorMock.tsx` (renders markdown via `markdownToHTML`, handles Flow reference/date link clicks, focuses on TOC slug, mirrors `getMarkdown()`) and wired it into `App.test.tsx`, `App.test-utils.tsx`, `DocumentEditorPane.test.tsx`, `ThreadPanels.command.test.tsx`.
- Adapted two App tests that asserted ProseKit HTML (`<p><br></p>` blank-line blocks, rendered `<h1>`/`<s>` from typed shortcuts) to the markdown storage contract.