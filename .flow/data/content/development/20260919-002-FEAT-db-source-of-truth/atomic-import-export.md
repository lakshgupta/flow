---
id: development/20260919-002-FEAT-db-source-of-truth/atomic-import-export
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Make import transactional and export replacement atomic
description: 'Medium findings M2/M3: all-or-nothing import and crash-safe export tree replacement'
tags:
    - fix
    - durability
status: Ready
---

# Make import transactional and export replacement atomic

Durability review findings **M2** and **M3**.

**Acceptance Criteria**

- `core.ImportWorkspace` either imports every document or leaves the database unchanged; a failure partway (for example an unreadable or malformed file) rolls back completely, with a test that injects a mid-import failure and asserts the pre-import document set is restored.
- `core.ExportWorkspace` never leaves the destination missing: a test that fails the export after the temp tree is written (and after the destination is moved aside) asserts the previous export tree is still present and intact.
- Existing behaviour preserved: strict vs `SkipInvalid` import semantics, the timestamped source backup, and the atomic temp-then-rename of the new tree.
- Full `go test ./...`, `go vet ./...`, and `gofmt` are clean.

**Evidence Strategy**

- Record the injected-failure test output for both import and export, plus the full-suite result and any mutation check confirming the tests fail against the current implementation.

## Context

- `ImportWorkspace` upserts document by document; a failure mid-run leaves a partially imported database. The pre-import markdown backup mitigates but does not make the store consistent.
- `ExportWorkspace` does `os.RemoveAll(OutDir)` and then `os.Rename(tempDir, OutDir)`; a crash between them destroys the previous tree. The existing `TestExportFailureLeavesPreviousTreeUntouched` only covers failures before the temp tree is complete.
