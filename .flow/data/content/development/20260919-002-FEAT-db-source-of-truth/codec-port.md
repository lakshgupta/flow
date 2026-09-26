---
id: development/20260919-002-FEAT-db-source-of-truth/codec-port
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Port markdown to block-JSON codec to Go
description: 'Port markdown to block-JSON codec to Go — DONE (commit pending): 11/11 tests green incl. round-trip, nested task lists, raw fallback, golden fixture; full go test exit 0'
tags:
    - implementation
    - codec
status: Done
---

# Port markdown to block-JSON codec to Go

Implement markdown ↔ block JSON in Go (`internal/blockjson` or on `internal/markdown`), covering paragraph, header H1–H3, nested-list, checklist, quote, code, table, image, delimiter, mermaid/excalidraw/math, and the verbatim raw fallback. It must produce the same block shapes as `frontend/src/blockEditor/markdownCodec.ts` so the API and editor agree.

**Acceptance Criteria**
- `go test ./internal/blockjson` green: round-trip parse→serialize→parse equality for every construct, including 3-level nested lists and nested task lists.
- Raw fallback: a document containing H4 and an unsupported construct round-trips byte-identical for those slices.
- Golden fixtures drawn from real `.flow/data` documents parse without error and match checked-in block JSON.

**Evidence Strategy**
- `go test ./internal/blockjson`; list golden fixture paths and recorded outputs in the task body.

**Evidence**
- New package `internal/blockjson`: `codec.go` (Block/ListItem/CheckItem types, `DefaultContentFormat`, JSON-tolerant data accessors), `parse.go` (goldmark AST → blocks, inline HTML rendering, raw fallback, table/image/nested-list/checklist extraction), `serialize.go` (blocks → markdown, marker-width indentation, table/fence emission), `inline.go` (HTML fragment parser + inline HTML↔markdown with code-span-preserving space collapsing).
- Dependency: added `github.com/yuin/goldmark v1.7.13` (was already in the module graph as indirect; now a direct require). Table + strikethrough extensions enabled; TaskList deliberately not enabled so checkboxes are detected in-code and keep nesting.
- `go test ./internal/blockjson/...` → `ok`, 11/11 tests pass: `TestRoundTripSupportedConstructs` (23 constructs incl. 3-level nested bullet/ordered lists, nested checklists, code/mermaid/excalidraw/math, tables, images, hard/soft breaks), `TestEmptyDocument`, `TestHeadingLevelsAndRawFallback`, `TestUnsupportedConstructIsPreservedVerbatim`, `TestNestedListStructure`, `TestNestedTaskListStructure`, `TestCustomAndCodeBlocks`, `TestTableAndImageBlocks`, `TestInlineHTMLConversion`, `TestDelimiterBlock`, `TestGoldenFixtures`.
- Golden fixture: `internal/blockjson/testdata/editorjs-codec-core.md` (body of the real workspace doc `development/20260919-002-FEAT-editorjs-migration/codec-core`) with checked-in `editorjs-codec-core.json`; regenerated via `go test ./internal/blockjson -update` and verified without it.
- `gofmt -l internal/blockjson` clean; `go vet ./internal/blockjson/...` clean; full `go test ./...` → exit 0.
- Note: `go mod tidy` also promoted `golang.org/x/sys` from indirect to direct (it was already directly imported); kept for a tidy module graph.