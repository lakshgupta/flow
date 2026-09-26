---
id: design/20260919-001-FEAT-editorjs-migration/design
type: note
graph: design/20260919-001-FEAT-editorjs-migration
title: Editor.js migration design
description: "Design proposal — status: Approved"
tags:
  - design
  - editor
  - editorjs
links: []
---

# Editor.js migration design

#### Feature: Migrate rich text editor from ProseKit to Editor.js

##### Status

Approved (2026-09-19). User decisions: **nested task lists** (fork/extend the nested-list tool to support checkboxes at any depth), **clean swap** (no legacy editor flag; ProseKit and the HTML conversion layer are removed).

##### Summary

Replace the ProseKit-based `RichTextEditor` with the same component contract backed by [Editor.js](https://github.com/codex-team/editor.js) — a block-style editor with native nested lists and a plugin toolbox. Storage stays **Markdown on disk** (architectural invariant: "Markdown is the source of truth"; the SQLite index is derived). A new first-party codec converts between markdown and Editor.js block JSON. All 6 mount points (`HomeSurface`, `DocumentEditorPane` ×2, `ThreadPanels` ×3, `RightSidebarPanel`) are swapped behind the identical props / `RichTextEditorHandle.getMarkdown()` handle, so the autosave/durability path (400ms debounce + 4s max-gap guard, teardown flushes, pagehide/visibilitychange keepalive flush) is untouched.

##### Problem

ProseKit's div-based flat-list DOM and the HTML-scraping (Turndown) conversion layer keep producing round-trip bugs — nested lists flatten after leaving and returning to a document, task checkboxes are lost. ProseKit has no native nested-list model; Editor.js does. The editor is also the component the user finds hardest to work with.

##### Goals

- Same component contract (`RichTextEditorProps`, `RichTextEditorHandle.getMarkdown()`), Editor.js internals — all mount points unchanged except imports of internals.
- **First-party codec** (`frontend/src/blockEditor/markdownCodec.ts`): markdown ↔ Editor.js blocks, mapping through a unified/remark AST — far more robust than HTML scraping. Custom constructs (mermaid/excalidraw fenced code blocks, Flow's wiki-style double-bracket inline reference links, date links, asset links) are explicit AST node types; unknown top-level shapes fall back to a **raw markdown block** (edited verbatim), so no content is ever lost on parse.
- Native nested lists (bullets/ordered) via `@editorjs/nested-list`; **nested task lists** via a forked/extended list tool with checkboxes at any depth.
- Flow features preserved: `/` toolbox, mermaid and excalidraw as custom block tools (reusing existing preview/dialog logic), Flow's wiki-style double-bracket inline reference links, date links, asset links, image upload/paste/drop, KaTeX math, inline toolbar (bold/italic/strike/code/link).
- Nested-list fix is structural: Editor.js stores real nesting — no HTML normalization needed.
- Remove ProseKit, ProseMirror keymaps (`table-exit`, `heading-exit`, `code-exit`, `tab-key`, `double-click-selection`, `list-collapse`), Turndown, and the `editorHTMLToMarkdown`/`markdownToHTML` editor path.

##### Non-Goals

- Changing what is stored on disk (still plain markdown the CLI reads).
- Editor.js v3 (in development — pin v2.x).
- Undo-history interop with app-level shortcuts beyond current scope.
- OS-desktop sticky notes feature (parked earlier, unaffected).

##### User Experience

- Editing feel changes from continuous-document to block-style: each block shows the `/` toolbox affordance; blocks are rearrangeable via drag handles.
- `/` opens the block toolbox (text, headings H1–H3, lists, checklist, quote, code, table, delimiter, mermaid, excalidraw, image, reference, math).
- Inline formatting via the Editor.js inline toolbar (bold/italic/strike/code/link).
- All documents open from existing markdown and save back to markdown transparently; nothing changes for the CLI or other readers of the notes.

##### Architecture

- **Codec** (`frontend/src/blockEditor/markdownCodec.ts`): pure functions `markdownToBlocks(md)` and `blocksToMarkdown(blocks)`. Uses `unified`/`remark` to parse markdown into an AST, then maps AST nodes ↔ Editor.js block data. Custom constructs are explicit AST node types (mermaid/excalidraw code blocks, flow-reference inline nodes, flow-date/asset links). Unknown top-level AST shapes fall back to a raw markdown block serialized verbatim on the way back out.
- **Editor shell** (`frontend/src/components/editor/RichTextEditor.tsx` — same file, same API, new internals): one Editor.js instance per mount; `onChange` → `blocksToMarkdown` → existing autosave path; external `value` pushes re-render blocks only when the incoming markdown actually differs from last-saved (same push-detection as today); `getMarkdown()` returns last-good markdown on save failure (durability contract).
- **Custom block tools** (`frontend/src/components/editor/blocktools/`): Mermaid, Excalidraw, FlowImage (custom uploader reusing `imageUploader`), Reference (inline tool for Flow's wiki-style double-bracket reference links), Math (KaTeX). Toolbox configuration gives the `/` menu.
- **Nested task lists**: fork/extend `@editorjs/nested-list` into a local `NestedTaskList` tool supporting `style: checklist` with checkboxes at any depth; codec maps markdown task list AST ↔ this block data.
- **Search highlight**: Editor.js has no ProseMirror decoration API — implement via a post-render DOM pass over rendered blocks (wrap matches in `<mark>`; clear on query change). Contained to the shell.
- **Removals**: `prosekit`, turndown, `define-editor-extension.ts`, `define-editor-highlight.ts`, `search-highlight.ts`, keymap modules (`table-exit-keymap`, `table-delete-keymap`, `heading-exit-keymap`, `code-block-exit-keymap`, `tab-key-keymap`, `double-click-word-selection`, `image-indent-keymap`, `list-collapse`), and their tests. `richText.ts` keeps only what the codec and legacy preview renderers still need.

##### Data And Interfaces

- New: `frontend/src/blockEditor/markdownCodec.ts` + tests; `frontend/src/components/editor/blocktools/*`; toolbox CSS.
- Changed: `RichTextEditor.tsx` internals (props/handle unchanged); the 6 mount-point components import the same component — no changes needed there beyond nothing.
- `package.json`: remove `prosekit`, `turndown` (and prosekit-adjacent deps); add `@editorjs/editorjs` and `@editorjs/{header,nested-list,checklist,quote,code,table,image,delimiter}`.
- Markdown on disk: unchanged format; codec must accept **all existing workspace notes** (golden files drawn from real docs).

##### Control Flow

Typing → Editor.js `onChange` (debounced by Editor.js) → `blocksToMarkdown()` → `RichTextEditorProps.onChange(markdown)` → existing 400ms/4s autosave → PUT to httpapi (markdown-first, index refreshed) — unchanged. Opening a document → markdown from store → `markdownToBlocks()` → `editor.render(blocks)`.

##### Edge Cases And Failure Modes

- Codec unknown construct → raw markdown block (lossless; serializes back verbatim on save).
- Editor.js save failure → surface in UI like today; `getMarkdown()` falls back to last-good markdown.
- Empty document → single empty paragraph block, not an error.
- Documents containing constructs not in the toolbox (e.g. H4+) → raw block fallback preserves them.

##### Testing Strategy

- **Codec round-trip suite** (critical): parse→serialize→parse equality per construct; golden-file tests over real workspace-style documents covering nested lists, nested task lists, tables, fenced code, mermaid/excalidraw, math, wiki-style reference links, date links, images, raw fallback. Replaces the scratch/ground-truth test files from the bug investigation (those are deleted as part of implementation).
- Component tests: mount/edit/`onChange` markdown, `getMarkdown()`, placeholder, read-only; adapt existing `RichTextEditor.test.tsx` and friends.
- Full vitest + `tsc --noEmit` after each task; manual pass on paste/drop/images in the running app.

##### Risks And Tradeoffs

- Nested task lists require maintaining a forked list tool (notable scope; accepted by user decision).
- No plugin/decoration API → search highlight via DOM pass is slightly hackier than ProseMirror marks.
- Editor.js v2 release cadence is slower than ProseKit's; pin the version.
- Port of custom keyboard behaviors (tab-indent, exit-code-block, table exit/delete handles) → Editor.js native behaviors cover most; gaps become custom tool wrappers, verified as acceptance criteria.
- Known wart: list markers/checkbox glyphs render inside blocks with Editor.js styling — visual polish differs from ProseKit initially; acceptable for v1.

##### Open Questions

- None blocking.
