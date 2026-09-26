---
id: development/20260919-002-FEAT-editorjs-migration/plan
type: note
graph: development/20260919-002-FEAT-editorjs-migration
title: Editor.js migration plan
description: 'Editor.js migration plan — status: Completed (all 6 tasks Done; 329/329 vitest, tsc clean)'
tags:
    - plan
    - editor
    - editorjs
links:
    - node: design/20260919-001-FEAT-editorjs-migration/design
      context: Plan implements the approved Editor.js migration design
      relationships:
        - relates-to
---

# Editor.js migration plan

Planning basis: approved design note `design/20260919-001-FEAT-editorjs-migration/design` (status Approved; user decisions: nested task lists, clean swap — no legacy flag).

Workstreams and sequencing:

1. **Foundation (codec-core)** — Editor.js deps in, markdown codec core (standard constructs), round-trip unit tests. Everything else consumes the codec, so this lands first. — **Done**
2. **Editor shell swap (shell-swap)** — RichTextEditor.tsx internals replaced behind the unchanged props/`getMarkdown()` handle; mount points untouched; component tests adapted. — **Done**
3. **Custom block tools (blocktools)** — mermaid, excalidraw, FlowImage, reference links, KaTeX math + codec extensions and toolbox wiring. — **Done**
4. **Nested task lists (task-lists)** — forked/extended list tool with checkboxes at any depth + codec mapping. — **Done**
5. **Search highlight (search-highlight)** — DOM-pass highlight for query/index matching current behavior. — **Done**
6. **Removal & cleanup (cleanup-removal)** — ProseKit/turndown/keymap modules and scratch files deleted; dependency prune; full validation. — **Done**

Feature status: **Completed**. Full frontend suite green (32 files / 329 tests) and `tsc --noEmit` clean. The cleanup run also restored the ProseKit-era trailing-newline contract in the shell and introduced the shared editor test double `frontend/src/test/editorMock.tsx`.

Note: the storage model is superseded by the next design (database as source of truth, markdown export only) — the codec/round-trip work here becomes the export path.