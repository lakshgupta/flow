---
id: development/20260919-002-FEAT-db-source-of-truth/store-schema
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Create internal/store and flow.db schema
description: 'Create internal/store and flow.db schema — DONE (commit pending): WAL + synchronous=FULL verified, integrity/backup/corruption tests green, go build ./... clean'
tags:
    - implementation
    - store
status: Done
---

# Create internal/store and flow.db schema

Introduce `internal/store` owning the new canonical `.flow/config/flow.db` (do NOT reuse `flow.index`). Schema: `documents` with `body_json` + `content_format` + `created_at`/`updated_at`, `document_revisions`, `attachments`, plus the edges/layout/GUI tables carried over from `internal/index`. Open with `journal_mode=WAL`, `synchronous=FULL`, `busy_timeout`; add a schema-version table, `IntegrityCheck()`, and `Backup(path)`.

**Acceptance Criteria**
- `go test ./internal/store` green: open/close, empty-file schema creation, idempotent version migration, `IntegrityCheck()` passes on a healthy DB and fails on a corrupted copy.
- `PRAGMA journal_mode` returns `wal` and `PRAGMA synchronous` reflects `FULL` on an opened store (asserted in a test).
- `flow.db` is created at `.flow/config/flow.db`; no new code path writes `flow.index`.

**Evidence Strategy**
- `go test ./internal/store -run 'TestSchema|TestIntegrity|TestBackup'`; record captured PRAGMA output and integrity/backup results in the task body.

**Evidence**
- New package `internal/store`: `doc.go` (durability model), `store.go` (`Open`/`Close`/`Path`/`DB`/`JournalMode`/`Synchronous`/`Checkpoint`), `schema.go` (versioned schema + idempotent migration), `health.go` (`IntegrityCheck` + `Backup` via `VACUUM INTO`).
- `internal/workspace`: added `DatabaseFileName = "flow.db"` and `Root.DatabasePath` (`filepath.Join(configDirPath, "flow.db")`); no existing field or behavior changed.
- `go build ./...` → clean. `go vet ./internal/store/...` → clean. `gofmt -l` → new files clean.
- `go test ./internal/store/...` → `ok` (tests: `TestSchemaCreatesCanonicalTables`, `TestOpenAppliesDurabilityPragmas` (journal_mode=wal, synchronous=FULL), `TestDatabasePathFollowsWorkspaceContract`, `TestOpenIsIdempotentAcrossReopen`, `TestIntegrityCheckHealthyAndCorrupted`, `TestBackupProducesRestorableSnapshot`).
- Integrity negative path: corrupting the documents b-tree page makes `IntegrityCheck()` return an error while `Open()` still succeeds.
- Backup: `VACUUM INTO` snapshot reopens and returns the inserted row; a second backup to the same target is rejected.
- Full `go test ./...` green on re-run (exit 0). One `internal/httpapi` temp-dir cleanup race appeared once under full-suite load; it passes `-count=3` in isolation and is unrelated to this package.