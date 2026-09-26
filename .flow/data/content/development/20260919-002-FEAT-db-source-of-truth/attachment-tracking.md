---
id: development/20260919-002-FEAT-db-source-of-truth/attachment-tracking
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Track uploaded assets in the attachments table
description: 'Medium finding M5: record uploads, clean up on delete, and correct the docs claim'
tags:
    - fix
    - durability
status: Ready
---

# Track uploaded assets in the attachments table

Durability review finding **M5**. `POST /api/files` writes the file beside the document but inserts no `attachments` row, a single-document delete leaves the asset on disk, and `docs/architecture.md` claims the store's `attachments` table tracks document references.

**Acceptance Criteria**

- Uploading a file records an `attachments` row (path, document id, mime, created time) in the same operation that writes the file.
- Deleting a document removes its attachment rows and either deletes or explicitly retains the on-disk files, with the chosen behaviour stated in the docs.
- When implemented, `docs/architecture.md` matches the real behaviour; until then, the sentence claiming attachment reference tracking must be corrected or removed.
- A test uploads an asset, asserts the row exists and is linked to the document, deletes the document, and asserts the documented post-delete state.
- Full `go test ./...`, `go vet ./...`, and `gofmt` are clean.

**Evidence Strategy**

- Record the upload/delete test output, the grep showing the docs sentence is accurate (or gone), and the full-suite result.

## Context

- The `attachments` table exists in `store/schema.go` and is only ever deleted from (`store.DeleteDocument`); no code inserts into it.
- Assets are written next to their document (`workspace.ResolveAssetDir` → the document's directory) and referenced from bodies as `/api/files?path=…`; graph rename rewrites those URLs (`mutations.go`), so the reference map is currently implicit in document bodies only.
- `desktop.Backend.UploadFile` bypasses HTTP and writes files the same way, so both paths need to record the row.
