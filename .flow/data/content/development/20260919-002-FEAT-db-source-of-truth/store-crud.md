---
id: development/20260919-002-FEAT-db-source-of-truth/store-crud
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Implement transactional store CRUD and revisions
description: 'Implement transactional store CRUD and revisions — DONE (commit pending): CRUD/filters/append-on-save + rollback test green, full go test exit 0'
tags:
    - implementation
    - store
status: Done
links:
    - node: development/20260919-002-FEAT-db-source-of-truth/store-schema
      context: CRUD builds on the store schema and open/durability primitives
      relationships:
        - depends-on
---

# Implement transactional store CRUD and revisions

Add create/read/update/delete and list-by-type/graph queries to `internal/store`. Each body update appends a `document_revisions` row and bumps `updated_at`; every mutation runs in a single `BEGIN`/`COMMIT` so failures leave no partial state.

**Acceptance Criteria**
- `go test ./internal/store` green for CRUD, list filters, and revision append (revision count grows by exactly one per save).
- A failure injected mid-transaction leaves the document and revision tables unchanged (rollback test).
- Updating only metadata does not append a body revision.

**Evidence Strategy**
- `go test ./internal/store -run 'TestCRUD|TestRevision|TestRollback'`; record test names and outcomes in the task body.

**Evidence**
- New `internal/store/documents.go`: `Document`/`Revision`/`DocumentFilter` types, `ErrNotFound`, `DefaultContentFormat = "editorjs"`, `CreateDocument`, `GetDocument`, `UpdateDocument`, `DeleteDocument`, `ListDocuments`, `ListRevisions`, plus row/JSON/time helpers.
- Semantics: create records the initial revision; update preserves `CreatedAt`, bumps `UpdatedAt`, and appends a revision only when `body_json`/`content_format` changed; delete removes the document plus its revisions and attachment metadata — all in one transaction each.
- `gofmt -l internal/store` clean; `go vet ./internal/store/...` clean.
- `go test ./internal/store/...` → `ok`, 10/10 tests pass. New tests: `TestDocumentCRUDAndRevisions` (create/get/tags, filters by graph/type/feature, +1 revision per body save, +0 for metadata-only, delete cascades revisions), `TestDocumentNotFoundErrors`, `TestCreateDocumentRejectsDuplicateID`, `TestUpdateDocumentRollsBackWhenRevisionAppendFails` (renaming `document_revisions` mid-update fails the revision append and the document row is left byte-identical with its original single revision).
- Full `go test ./...` → exit 0.