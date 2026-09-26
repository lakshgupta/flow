---
id: development/20260919-002-FEAT-db-source-of-truth/write-serialization
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Make concurrent workspace saves wait instead of failing with SQLITE_BUSY
description: 'Medium finding M1: retry/serialize overlapping writers and stop taking a write lock on read-only opens'
tags:
    - fix
    - durability
status: Ready
---

# Make concurrent workspace saves wait instead of failing with SQLITE_BUSY

Durability review finding **M1**. Store connections set `busy_timeout(5000)`, but in WAL mode SQLite returns `SQLITE_BUSY` immediately when another connection holds the write lock, so a second in-flight save fails rather than waiting.

**Acceptance Criteria**

- A save that overlaps another writer either succeeds or is retried, instead of surfacing a raw `SQLITE_BUSY` to the editor.
- A test drives two overlapping saves through the service (or workspace write path) and requires both to be persisted, with no 500 and no lost edit.
- Read-only commands no longer take a write lock: `store.Open` must not run DDL (`CREATE TABLE IF NOT EXISTS schema_migrations`) on every open — verify `flow search`/`flow node list` against a locked database still work.
- Full `go test ./...`, `go vet ./...`, and `gofmt` are clean.

**Evidence Strategy**

- Record the concurrent-save test output, the locked-database read command output, and the full-suite result.

## Context

- Observed in `cmd/flow.TestServiceKillMidSavePreservesContent`: with another connection holding the write lock, a service save returned 500 and `database is locked (5) (SQLITE_BUSY)` in under 500 ms despite `busy_timeout(5000)`.
- The store's doc comment claims short-lived concurrent processes "wait instead of failing"; that is not true for WAL write-lock contention and should be corrected as part of the fix.
- `store.Open` currently runs `CREATE TABLE IF NOT EXISTS schema_migrations` and a version read on every open, and the HTTP path opens the store per request.
