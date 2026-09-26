---
id: development/20260919-002-FEAT-db-source-of-truth/plan
type: note
graph: development/20260919-002-FEAT-db-source-of-truth
title: DB source-of-truth migration plan
description: 'DB source-of-truth migration plan — status: In Progress (migration complete: all 13 planned tasks Done, including review-migration; the durability review opened 7 follow-up tasks: rename-atomicity, write-serialization, atomic-import-export, revision-retention, home-update-support, and attachment-tracking Done, and Ready durability-hardening)'
tags:
    - plan
    - storage
    - durability
links:
    - node: design/20260919-002-FEAT-db-source-of-truth/design
      context: Plan implements the approved DB source-of-truth design
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/store-schema
      context: Plan covers this implementation task
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/store-crud
      context: Plan covers this implementation task
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/codec-port
      context: Plan covers this implementation task
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/import-export
      context: Plan covers this implementation task
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/pre-upgrade-export
      context: Plan covers this implementation task
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/core-store-flip
      context: Plan covers this implementation task
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/adapters-routing
      context: Plan covers this implementation task
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/editor-blockjson
      context: Plan covers this implementation task
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/stop-file-reads
      context: Plan covers this implementation task
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/docs-architecture
      context: Plan covers this implementation task
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/test-migration
      context: Plan covers this implementation task
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/review-migration
      context: Plan covers this implementation task
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/service-restart-test
      context: Plan covers this follow-on validation task
      relationships:
        - relates-to
    - node: development/20260919-002-FEAT-db-source-of-truth/findings
      context: Plan covers this review record
      relationships:
        - relates-to
---

# DB source-of-truth migration plan

Planning basis: approved design note `design/20260919-002-FEAT-db-source-of-truth/design` (status Approved). Decisions: canonical `.flow/config/flow.db`; bodies stored as Editor.js block JSON (CLI/TUI adapted); markdown export-only; automatic rollback export before version upgrades/risky migrations.

## Workstreams and sequencing

1. **Store foundation** — `internal/store` + `flow.db` schema, WAL/`synchronous=FULL`, integrity + backup primitives, transactional CRUD, revision history.
2. **Codec port** — markdown ↔ block JSON in Go, mirroring the frontend codec, with golden files from real `.flow/data`.
3. **Import/export** — `flow import` / `flow export`, bootstrap auto-import with timestamped backup, atomic export.
4. **Upgrade safety** — automatic rollback export before version upgrades/risky migrations.
5. **Core flip** — `internal/core` writes DB-first and reads DB; drop file writes + index refresh from the normal path.
6. **Adapters** — route CLI/service/desktop through the store; graph membership becomes DB columns.
7. **Editor** — load/save block JSON directly; no per-edit markdown round-trip; durability contract preserved.
8. **Stop file reads** — markdown is no longer read on normal operation; export/import remain.
9. **Docs + validation + review** — architecture.md invariants, full test matrix with failure injection, durability review.

## Assumptions

- Content format in the DB is Editor.js block JSON (`FlowBlock[]`), with markdown derived for display/export.
- One local writer; SQLite `busy_timeout` covers transient concurrent processes.
- Binary attachments stay on disk; the DB tracks references.
- Existing frontend API contract stays; only the payload gains block JSON.

## Risks

- Data loss during migration is the top risk — mitigated by import backup, revision history, pre-upgrade snapshots, and export-based restore tests.
- CLI/TUI JSON semantics are a user-visible behavior change.
- Large staged change; the DB must prove import correctness before markdown stops being read.

Each task body carries Acceptance Criteria and Evidence Strategy; dependencies are `depends-on` edges.

## Progress

Last updated 2026-09-20 (migration complete). Done: store-schema, store-crud, codec-port, import-export, core-store-flip, adapters-routing, pre-upgrade-export, editor-blockjson, stop-file-reads, docs-architecture, test-migration, service-restart-test, review-migration, write-serialization, atomic-import-export, revision-retention, home-update-support, attachment-tracking. The durability review found 1 High (resolved as rename-atomicity) plus 6 Medium and 7 Low findings; follow-up tasks: rename-atomicity (Done), write-serialization (Done — also fixed the concurrent index-rebuild corruption found as M7), atomic-import-export (Done — import is one transaction and export replacement never deletes the previous tree), revision-retention (Done — the newest 50 revisions per document are kept, enforced on every append and by `PruneRevisions`), home-update-support (Done — `applyDocumentPatch` handles `HomeDocument`, so the CLI and the generic document API can write home), attachment-tracking (Done — uploads record an `attachments` row and a document delete removes the files that row names), durability-hardening (Done — L1 records every applied schema version, L2 guards an explicit `--store` target, L3 detects orphan rows in `IntegrityCheck`, L4 commits graph-rename store rows before the disk move, L5 tolerates a markdown export failure once the database snapshot exists, L6 indexes the path lookup, L7 commits reference stripping and deletion as one unit). **All 21 tasks are done; the migration is complete and the durability review's High, Medium, and Low findings are all resolved.**
