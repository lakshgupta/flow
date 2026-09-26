---
id: development/20260919-002-FEAT-db-source-of-truth/durability-hardening
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Harden the low-severity durability findings
description: 'Low findings L1-L7: migration version recording, --store guard, FKs, graph rename ordering, upgrade export failure, path lookup, delete atomicity'
tags:
    - fix
    - durability
status: Ready
---

# Harden the low-severity durability findings

Durability review findings **L1–L7**. Each item is independently checkable; the task is done when every listed item is either fixed or explicitly recorded as accepted with a rationale.

**Acceptance Criteria**

- L1: `schema_migrations` records each schema version actually applied, not only the final target version (verify with a test that applies a two-step migration).
- L2: `flow import`/`flow export --store <path>` run the pre-upgrade guard for the given store path, or the bypass is documented as intentional; a test asserts no pending migration runs without a snapshot.
- L3: revision/attachment rows cannot outlive their document (either foreign keys with cascade, or a test proving every delete path cascades).
- L4: `RenameGraph` renames on-disk directories only after the store rows are committed, or recovers a mismatch on the next open; a test covers a failure between the disk rename and the store writes.
- L5: a markdown export failure during a version upgrade does not block workspace access when the database snapshot succeeded (for example, record the export failure in the manifest and continue); a test covers an unrenderable document.
- L6: path lookups do not list every document (index `documents.path` and query by path); a benchmark or test asserts a single lookup query.
- L7: deleting a document and stripping its references commit as one unit; a test injects a failure between them and asserts no referencer is left stripped.
- Full `go test ./...`, `go vet ./...`, and `gofmt` are clean.

**Evidence Strategy**

- Record one line of evidence per item (test name + result, or the accepted-risk rationale recorded in the findings note), plus the full-suite result.

## Context

See the `findings` note in this sub-graph for the full description of L1–L7.
