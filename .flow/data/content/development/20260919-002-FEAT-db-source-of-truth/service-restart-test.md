---
id: development/20260919-002-FEAT-db-source-of-truth/service-restart-test
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Add a service-level restart test that kills the service mid-save
description: SIGKILL flow service --serve-internal mid-save; verify no content lost and store integrity on reopen
status: Done
links:
    - node: development/20260919-002-FEAT-db-source-of-truth/test-migration
      context: Extends durability validation to the running service process
      relationships:
        - depends-on
---

# Add a service-level restart test that kills the service mid-save

Add a service-level restart test that launches the real `flow service --serve-internal` process against a temporary workspace, kills it with SIGKILL while a save is in flight, and verifies on reopen that no content was lost and the store is intact.

**Acceptance Criteria**

- The test drives a real child `flow service --serve-internal` process over a real loopback socket (HTTP handler -> core -> workspace -> store -> SQLite WAL recovery).
- A save is in flight when the process is killed; the test proves the request had not completed before the kill.
- After the kill, reopening `flow.db` shows the previously committed content, its revision, and passing integrity.
- An acknowledged save survives a hard kill and reopen.
- The suite stays green and the test is deterministic (no sleep-based races on the outcome).

**Evidence Strategy**

- Record the test name, the injected-failure scenarios, and the commands run.

**Depends On**

- `test-migration` (store-level crash/lock/restore validation) — this extends durability coverage to the running service process.

## Evidence

Added `cmd/flow/service_restart_test.go::TestServiceKillMidSavePreservesContent` (package `main`, so it can reuse the CLI test harness and build the real binary). It builds `./cmd/flow`, initializes a throwaway workspace with a note (`notes/durable`, body "old durable content"), and drives three scenarios through the real service process:

1. **Concurrent writer contention** — the test pins a SQLite connection with `BEGIN IMMEDIATE` + `UPDATE`, then PUTs a new body. The service refuses with **500** and a clear `database is locked (5) (SQLITE_BUSY)` error; after the lock is released the document, its single revision, and `IntegrityCheck()` are unchanged, and the API still reads the old body.
2. **Killed mid-save** — the test streams a PUT whose body is only half delivered (Content-Length set to the full length, reader blocks after the first half), so the handler is stuck reading the body. The test asserts the request is still in flight, `SIGKILL`s the process, and requires the request to fail. Reopening `flow.db` shows the old body, 1 revision, and passing integrity — nothing was partially written.
3. **Acknowledged save survives a kill** — the restarted service PUTs the new body (200), the test `SIGKILL`s the process, and reopening shows the new body and 2 revisions with passing integrity.

**Validation**

- `go test ./cmd/flow/ -run TestServiceKillMidSavePreservesContent -v` → PASS (~2.3s).
- Stability: `go test ./cmd/flow/ -run TestServiceKillMidSavePreservesContent -count=2` → PASS (~4.9s).
- `go test ./...` → exit 0; `go vet ./...` → clean; `gofmt -l` on the new file → empty.
- **Mutation check (teeth):** making `store.UpdateDocument`'s UPDATE match no rows (so a save silently persists nothing) fails the test at `restart save status = 500, want 200`. Reverted and passing.

No production code changed; this task adds test coverage only.
