---
id: development/20260919-002-FEAT-db-source-of-truth/revision-retention
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Add a revision retention policy for document_revisions
description: 'Medium finding M4: bound unbounded revision growth from autosaves'
tags:
    - fix
    - durability
status: Ready
---

# Add a revision retention policy for document_revisions

Durability review finding **M4**. Every body-changing save appends a `document_revisions` row and the editor autosaves on a 400 ms idle / 4 s max-gap cadence, so `flow.db` grows without bound on a long-lived workspace.

**Acceptance Criteria**

- A documented retention policy bounds revision growth per document (for example keep the newest N revisions and/or prune revisions older than a configured age).
- Pruning runs at a defined point (workspace open, a maintenance command, or on save) and never removes the newest revision of a document.
- A test creates more revisions than the policy allows and asserts the retained set matches the policy while the current document body stays untouched.
- Full `go test ./...`, `go vet ./...`, and `gofmt` are clean.

**Evidence Strategy**

- Record the retention test output (retained count and current body), the policy decision recorded in the design note or home.md, and the full-suite result.

## Context

- `store.UpdateDocument` appends a revision whenever `body_json` or `content_format` changes and has no pruning counterpart; there is no `VACUUM`/compaction step for the store.
- The pre-upgrade snapshot and `SnapshotDatabase` copy the whole database, so unbounded growth also inflates every rollback point.
