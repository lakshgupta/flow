---
id: development/20260919-002-FEAT-db-source-of-truth/review-migration
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Review store durability and data-loss risks
description: Severity-ordered review of the store, migration safety, and leftover legacy markdown-canonical code
tags:
    - review
status: Done
links:
    - node: development/20260919-002-FEAT-db-source-of-truth/test-migration
      context: Review follows the full validation matrix
      relationships:
        - depends-on
    - node: development/20260919-002-FEAT-db-source-of-truth/rename-atomicity
      context: Follow-up from the durability review findings
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/write-serialization
      context: Follow-up from the durability review findings
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/atomic-import-export
      context: Follow-up from the durability review findings
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/revision-retention
      context: Follow-up from the durability review findings
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/attachment-tracking
      context: Follow-up from the durability review findings
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/durability-hardening
      context: Follow-up from the durability review findings
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/home-update-support
      context: Follow-up from the durability review findings
      relationships:
        - relates-to
---

# Review store durability and data-loss risks

Review the store implementation and the migration for correctness, durability, and data-loss risk: transaction boundaries, WAL/FULL/checkpoint behavior, backup/restore paths, import conflict handling, attachment referencing, and any leftover code that still treats markdown as canonical.

**Acceptance Criteria**

- Findings recorded severity-ordered with area, impact, and recommended fix.
- No unresolved High finding; any Medium/Low findings have linked follow-up tasks.
- Explicit statement of residual risks and untested paths, or "No material findings".

**Evidence Strategy**

- Record the findings note, follow-up task ids, and residual-risk list; link this task to the validation task it reviews.

## Findings

Full detail, impact, and recommended fixes are in the `findings` note in this sub-graph: **1 High (resolved during this review), 5 Medium, 7 Low**.

**High — resolved during this review**

- **H1 — identity change could lose the document and its revision history** (correctness / data loss). `workspace.persistDocument` handled an id change with `DeleteDocument` then `CreateDocument` in two transactions; a crash between them left no row, and the delete had already dropped the revision history. Fixed with `store.RenameDocument` (one transaction, in-place id update, revisions and attachments moved) used by `persistDocument`. Task: `rename-atomicity` (Done).

**Medium — linked follow-up tasks**

- **M1 — concurrent saves fail fast with `SQLITE_BUSY`** despite `busy_timeout(5000)` (observed: 500 `database is locked (5)` in under 500 ms while another connection held the write lock). Task: `write-serialization` (Ready).
- **M2 — import is not transactional**; a mid-run failure leaves a partially imported database. Task: `atomic-import-export` (Ready).
- **M3 — export tree replacement is non-atomic** (`RemoveAll` then `Rename`); a crash in the window destroys the previous export tree. Task: `atomic-import-export` (Ready).
- **M4 — `document_revisions` grows without bound**; the editor autosaves on a 400 ms/4 s cadence and there is no retention or pruning. Task: `revision-retention` (Ready).
- **M5 — the `attachments` table is never populated** and `docs/architecture.md` claims it tracks document references; deleted documents leave orphaned assets. Task: `attachment-tracking` (Ready).
- **M6 — the home document cannot be updated through the CLI or generic API** (`workspace.applyDocumentPatch` has no `markdown.HomeDocument` case; reproduced with `unsupported document type markdown.HomeDocument`). Task: `home-update-support` (Ready).

**Low — bundled follow-up**

- **L1** `schema_migrations` records only the target version. **L2** `--store <path>` overrides bypass the upgrade guard. **L3** no foreign keys on revisions/attachments. **L4** `RenameGraph` renames the on-disk directory before persisting store rows (partial-mutation window). **L5** a pre-upgrade markdown export failure aborts every command including the case where the DB snapshot already succeeded. **L6** `findStoreRecordByPath` lists all documents per lookup. **L7** delete reference-strip writes and the delete commit separately. Task: `durability-hardening` (Ready).

## Validation

- New fix `store.RenameDocument` + `persistDocument`: `go test ./internal/store/ -run TestRenameDocumentIsAtomicAndCarriesRevisions -v` PASS; `go test ./internal/workspace/ -run 'TestUpdateDocumentIDChangeMovesRevisionsAtomically|TestUpdateDocumentByIDRenamesStoredPath' -v` PASS.
- Mutation check (teeth): restoring the old delete-then-create behavior fails `TestUpdateDocumentIDChangeMovesRevisionsAtomically` with `revisions after rename = 1, want 2`.
- `go test ./...` exit 0; `go vet ./...` clean; `gofmt -l internal/store internal/workspace` empty.
- Evidence carried from `test-migration` and `service-restart-test` (both Done) for the crash, lock, restore, and service-kill scenarios this review builds on.

## Residual Risks

- Multi-process writers are only partially modeled; there is no end-to-end test of two concurrent saves through the service (M1).
- Caller-level multi-document mutations (graph rename/delete) have no atomicity test; only individual store transactions are atomic (L4, L7).
- `RenameDocument` rollback is proven by fault injection, not by a real `SIGKILL` mid-transaction on disk.
- The `flow sync` (jira/aha) write paths were not re-reviewed against the new store path.
- Attachments have no test coverage because the feature is unimplemented (M5).

## Legacy Code Check

No leftover markdown-canonical code was found on the operating path: markdown parsing is reachable only from `internal/core/migrate.go` (import/export) and the derived index refuses to rebuild from files without a registered store projector. The only stale statement identified is the `attachments` claim in `docs/architecture.md`, tracked by `attachment-tracking` (M5).
