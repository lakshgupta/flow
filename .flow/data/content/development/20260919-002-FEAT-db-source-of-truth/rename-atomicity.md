---
id: development/20260919-002-FEAT-db-source-of-truth/rename-atomicity
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Make a document identity change atomic and history-preserving
description: 'High finding H1: RenameDocument replaces delete-then-create so a crash cannot lose the document or its revisions'
tags:
    - fix
    - durability
status: Done
---

# Make a document identity change atomic and history-preserving

Fix the High finding from the durability review (`review-migration`, finding H1): an id change (API `id` field, `flow update --id`) used a delete-then-create pair, so a crash between the two transactions lost the document entirely, and the delete had already cascaded away its revision history.

**Acceptance Criteria**

- A store API renames a document's id in a single transaction, moving its revisions and attachment references to the new id.
- `workspace.persistDocument` uses it instead of delete-then-create.
- `internal/store.TestRenameDocumentIsAtomicAndCarriesRevisions`: revisions are carried over, a rename onto a taken id is refused without touching the source, and a fault injected inside the rename leaves the original document, content, and revisions intact.
- `internal/workspace.TestUpdateDocumentIDChangeMovesRevisionsAtomically`: after an id change the old id is gone, the content is unchanged, and the new id keeps the same revision count.
- Full `go test ./...`, `go vet ./...`, and `gofmt` are clean.

**Evidence Strategy**

- Record the focused test runs, the mutation check that proves the new tests fail against the old delete-then-create behavior, and the full-suite result.

## Evidence

Implemented during the durability review.

**Production change**

- `internal/store/documents.go`: new `Store.RenameDocument(previousID string, doc Document) (Document, error)`. One transaction, no delete: it reads the existing row (body/format/created), `UPDATE documents SET id = ?, … WHERE id = ?`, then `UPDATE document_revisions SET document_id = ? WHERE document_id = ?` and `UPDATE attachments SET document_id = ? WHERE document_id = ?`, appends a revision only when the body changed, and commits. A rename onto an existing id fails on the primary-key constraint (and `persistDocument`'s `failIfExists` guard already refuses it earlier). `CreatedAt` is preserved; `UpdatedAt` is bumped.
- `internal/workspace/store_backend.go`: `persistDocument` now calls `RenameDocument(previousID, record)` for the identity-change branch instead of `DeleteDocument(previousID)` + `CreateDocument(record)`.

**Validation**

- `go test ./internal/store/ -run TestRenameDocumentIsAtomicAndCarriesRevisions -v` → PASS.
- `go test ./internal/workspace/ -run 'TestUpdateDocumentIDChangeMovesRevisionsAtomically|TestUpdateDocumentByIDRenamesStoredPath' -v` → PASS.
- `go test ./...` → exit 0; `go vet ./...` → clean; `gofmt -l internal/store internal/workspace` → empty.
- **Mutation check (teeth):** restoring the old delete-then-create behavior in `persistDocument` fails the workspace test with `revisions after rename = 1, want 2`; restored and passing.
