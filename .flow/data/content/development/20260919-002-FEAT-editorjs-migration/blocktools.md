---
id: development/20260919-002-FEAT-editorjs-migration/blocktools
type: task
graph: development/20260919-002-FEAT-editorjs-migration
title: Build custom block tools (mermaid, excalidraw, image, reference, math)
description: 'Custom block tools — DONE (commit pending): mermaid w/ live preview, excalidraw canvas overlay, KaTeX math, reference inline tool, lang-preserving code; codec emits distinct mermaid/excalidraw/math types; 62/62 tests, tsc clean'
tags:
    - implementation
    - blocktools
status: Done
links:
    - node: development/20260919-002-FEAT-editorjs-migration/shell-swap
      context: Custom tools register into the swapped shell and extend the codec
      relationships:
        - depends-on
---

# Build custom block tools (mermaid, excalidraw, image, reference, math)

Implement custom Editor.js block tools under `frontend/src/components/editor/blocktools/`: Mermaid (renders via existing mermaid preview logic), Excalidraw (reuses existing excalidraw dialog/scene serialization), FlowImage (upload/paste/drop via existing imageUploader and documentPath handling), Reference (inserts Flow's wiki-style double-bracket reference links; click behavior reuses onReferenceOpen/onDateOpen/onAssetOpenInThread contract), Math (KaTeX rendering). Extend the codec: mermaid/excalidraw fenced code blocks, image blocks, math blocks, reference/date/asset inline mapping. Wire the toolbox config so `/` lists: text, headings, lists, checklist, quote, code, table, delimiter, mermaid, excalidraw, image, reference, math.

**Acceptance Criteria**
- Codec round-trip tests extended and green for: mermaid block, excalidraw block, image with uploaded path, math block, inline reference/date/asset links.
- `/` toolbox opens with all listed tools; inserted mermaid/excalidraw blocks render previews.
- Existing editor-adjacent tests (double-click, image utils) still pass; `tsc --noEmit` clean.

**Evidence Strategy**
- `npx vitest run src/blockEditor src/components/editor` green; `npx tsc --noEmit` clean; manual toolbox check noted in task body.
