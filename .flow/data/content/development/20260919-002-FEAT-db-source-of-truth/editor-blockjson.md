---
id: development/20260919-002-FEAT-db-source-of-truth/editor-blockjson
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Switch editor to block-JSON load and save
description: Frontend loads/saves Editor.js block JSON via the API; no per-edit markdown round-trip; durability preserved
tags:
    - implementation
    - frontend
status: Done
links:
    - node: development/20260919-002-FEAT-db-source-of-truth/adapters-routing
      context: The editor block-JSON API is served by the routed adapters
      relationships:
        - depends-on
---

# Switch editor to block-JSON load and save

Expose block JSON on the document API and have the frontend editor load/save it directly, removing the per-edit markdown↔block round-trip. Preserve the durability contract: 400ms debounce + 4s max-gap, teardown flushes, pagehide keepalive, and last-good content on save failure.

**Acceptance Criteria**
- Editor mounts from DB block JSON without parsing markdown and autosave sends block JSON (payload assertion).
- Autosave echoes are still skipped and typing is never clobbered by an echo.
- `RichTextEditor` tests, the App suite, and `tsc --noEmit` are green.

**Evidence Strategy**
- `cd frontend && npx vitest run` + `npx tsc --noEmit`; record payload assertion and suite totals in the task body.

## Implementation

Backend (API contract gains a canonical block channel; markdown stays the derived read/display model):
- `markdown.WorkspaceDocument.BlocksJSON` carries the stored `body_json` verbatim out of store-backed readers.
- `DocumentResponse.blocks` / `HomeResponse.blocks` (`json.RawMessage`) expose it; `createDocumentRequest`, `updateDocumentRequest` and `HomeUpdateRequest` accept `blocks`.
- `core.CreateDocumentRequest.Blocks` / `core.UpdateDocumentPatch.Blocks` and the workspace inputs gain `Blocks`.
- `workspace.persistDocument(..., blocksJSON, ...)` stores the sent block JSON verbatim (`storeRecordFromDocument` overrides `body_json`/`content_format`); the markdown body is derived from the blocks (`core.MarkdownFromBlockJSON`) only for validation, reference rewrites, and the derived read model. Command bodies stay on the markdown path (Taskfile YAML, not rich text).

Frontend:
- `RichTextEditor` takes `blocks?: FlowBlock[]` and mounts/re-renders straight from them (no `markdownToBlocks` on the blocks path), emits `onChange(markdown, blocks)`, and exposes `getBlocks()` alongside `getMarkdown()`; echo-skip markers now include serialized block JSON so an autosave echo can never clobber typing.
- `DocumentFormState.blocks` / `HomeFormState.blocks` are seeded from the API and written on every edit (`updateDocumentBlocks` / `updateThreadFormBlocks` / `updateHomeBlocks`); autosave payloads include `blocks` for non-command documents.
- Flush paths (400ms debounce, 4s max-gap, teardown, pagehide keepalive) sync live blocks from the editor handles before saving.

## Evidence
- `cd frontend && npx tsc --noEmit` → clean.
- `cd frontend && npx vitest run` → 32 files, 331 tests passed.
  - `RichTextEditor.test.tsx`: new "mounts from stored block JSON without parsing markdown" (a `rawMarkdown` block that markdown parsing would not reproduce arrives verbatim) and "skips autosave echoes on the block-JSON channel too"; existing debounce/echo/durability tests now assert the block-JSON second argument.
  - `App.test.tsx` "preserves edited content after switching nodes and back": PUT payload assertion includes a `blocks` array containing the typed content; "keeps document properties independent from the sidebar table of contents" asserts the full payload including derived blocks.
- Backend: `go test ./...` green. New `internal/workspace` `TestCreateAndUpdatePersistVerbatimBlockJSON` (create + update with `rawMarkdown` blocks store `body_json` byte-for-byte) and `internal/httpapi` `TestNewMuxPersistsVerbatimBlockJSON` (PUT blocks → response `blocks` echoed and GET round-trips; `body` remains derived markdown).
- `go vet ./...` and `gofmt` clean on changed files.