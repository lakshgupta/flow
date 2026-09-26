---
id: development/20260919-002-FEAT-editorjs-migration/codec-core
type: task
graph: development/20260919-002-FEAT-editorjs-migration
title: Add Editor.js deps and core markdown codec
description: 'Deps + markdownCodec core — DONE (commit pending): 51/51 codec tests green, tsc clean'
tags:
    - implementation
    - codec
status: Done
---

# Add Editor.js deps and core markdown codec

Add `@editorjs/editorjs` + official tools (`header`, `nested-list`, `checklist`, `quote`, `code`, `table`, `image`, `delimiter`) and `unified`/`remark-parse` (+ gfm) to the frontend. Create `frontend/src/blockEditor/markdownCodec.ts` exporting pure functions `markdownToBlocks(md: string): BlockData[]` and `blocksToMarkdown(blocks: BlockData[]): string`, mapping through the remark AST: paragraphs, headings H1–H3 (H4+ → raw fallback), bullet/ordered nested lists, quotes, fenced code, tables, images, inline formatting (bold/italic/strike/code/link). Unknown constructs become a `rawMarkdown` block whose saved output is the verbatim source slice.

**Acceptance Criteria**
- `npx tsc --noEmit` passes with the new module and deps installed.
- Round-trip unit tests pass: for each supported construct, `blocksToMarkdown(markdownToBlocks(md))` re-parses to an equivalent AST (normalized); nested lists (3 levels), ordered lists, mixed nested lists included.
- Raw fallback: a doc containing H4 and an unsupported construct round-trips byte-identical for those slices.
- Empty string → single empty paragraph block; empty blocks → `""`.

**Evidence Strategy**
- `cd frontend && npx vitest run src/blockEditor/markdownCodec.test.ts` green; `npx tsc --noEmit` clean; outputs recorded in the task body at close.
