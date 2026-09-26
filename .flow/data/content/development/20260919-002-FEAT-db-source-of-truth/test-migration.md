---
id: development/20260919-002-FEAT-db-source-of-truth/test-migration
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Validate the DB migration end to end with failure injection
description: Store, codec, import/export golden, kill-mid-write, lock, restore; full Go + frontend suites
tags:
    - test
    - validation
status: Done
links:
    - node: development/20260919-002-FEAT-db-source-of-truth/stop-file-reads
      context: End-to-end validation runs against the store-only read path
      relationships:
        - depends-on
    - node: development/20260919-002-FEAT-db-source-of-truth/pre-upgrade-export
      context: Validation includes upgrade rollback snapshots
      relationships:
        - depends-on
---

# Validate the DB migration end to end with failure injection

Run the full validation matrix for the migration: store unit tests, Go codec round-trips, import→export→import goldens over real `.flow/data`, killed-mid-write, DB lock (`busy_timeout`), restore from export snapshot, and the complete Go + frontend suites on DB fixtures.

**Acceptance Criteria**

- All suites green: `go test ./...`, `cd frontend && npx vitest run`, `npx tsc --noEmit`.
- Kill-mid-write test shows no partial document and no lost prior revision.
- DB-lock test surfaces a clear busy/timeout error without corruption.
- Restore-from-export reproduces the pre-failure content exactly.

**Evidence Strategy**

- Record each command and its output summary, plus the failure-injection scenario results, in the task body.

## Evidence

All four acceptance criteria are met. New coverage: `internal/store/failure_test.go` (crash + lock) and `internal/core/migrate_test.go::TestRestoreFromExportReproducesContentAfterDataLoss` (disaster recovery).

**1. Suites green**

- `go test ./...` → exit 0 (all packages `ok`, no failures).
- `go vet ./internal/store/ ./internal/core/` → no output; `gofmt -l` on both changed files → empty.
- `cd frontend && npx tsc --noEmit` → clean; `npx vitest run` → **32 files / 331 tests passed**.

**2. Kill-mid-write — no partial document, no lost revision**
`TestKillMidWriteLeavesNoPartialDocumentOrLostRevision` spawns a subprocess that opens the database, updates a document and inserts a revision inside a transaction, then exits `os.Exit(1)` without committing. Reopening the database shows the original title/body and exactly **1** revision (the pre-existing one), and `IntegrityCheck()` passes — the uncommitted frames are discarded, so no partial row and no revision lost.
*Mutation check (teeth):* making the helper `Commit()` before exiting fails the test (`document changed across a killed write: ... Title:"partial title" ...`). Restored and passing.

**3. DB lock — clear busy error, no corruption**
`TestBusyWriterReportsLockWithoutCorruption` holds a write lock from a second connection, then has a `busy_timeout(150)` store attempt an update. `UpdateDocument` returns a clear SQLite **locked/busy** error (asserted on the message), does not hang, and once the lock is released the committed content is unchanged and `IntegrityCheck()` passes.

**4. Restore-from-export reproduces content exactly**
`TestRestoreFromExportReproducesContentAfterDataLoss` imports the fixture tree, exports markdown and takes a physical `SnapshotDatabase` copy, then deletes `flow.db` plus `-wal`/`-shm` (total loss). Re-importing the export directory, and separately restoring the DB snapshot, each reproduce every document's content byte-for-byte (id, type, graph, feature slug, title, description, `body_json`, content format, task status, command fields, tags, frontmatter); counts must match.
*Mutation check (teeth):* skipping the restore import fails the test (`restored 0 documents, want 5`). Restored and passing.

**5. End-to-end CLI disaster recovery (throwaway workspace)**
`flow -g configure` + `flow init` + `flow create note` + `flow export`, then `rm flow.db* flow.index*`:

- before restore, `flow search durable` → `No indexed matches for "durable"` (nothing is read from stale files or a stale index);
- `flow import --in <export> --no-backup` → `Imported 2 document(s)`;
- after restore, `flow node read --id notes/crash-survivor` returns the full document and `flow search durable` matches it, with `flow.db` (+`-wal`/`-shm`) recreated and `flow.index` rebuilt from it.

No production code changed for this task; it is validation plus the failure-injection tests above.
