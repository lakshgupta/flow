---
id: design/20260919-002-FEAT-db-source-of-truth/design
type: note
graph: design/20260919-002-FEAT-db-source-of-truth
title: Database source of truth design
description: 'Design proposal — status: Approved'
tags:
    - design
    - storage
    - durability
links:
    - node: design/20260919-002-FEAT-db-source-of-truth/design-review
      context: The design note records the design that this task approves
      relationships:
        - maps-to
---

#### Feature: Database as the source of truth (JSON content, markdown export)

##### Status

Approved (2026-09-19). User decisions: canonical DB file is the new `.flow/config/flow.db`; content is stored as **JSON** (Editor.js block data), with the CLI/TUI adapted to read/write JSON; markdown becomes an export-only artifact; an automatic export runs before version upgrades and risky migrations so rollback is possible.

##### Summary

Make SQLite the single canonical store for all content — home, notes, tasks, commands. The database lives at `.flow/config/flow.db` and replaces the derived `.flow/config/flow.index`. Every surface (CLI, TUI, `flow service`, desktop) reads and writes the DB through `internal/core`. Document bodies are stored as **Editor.js block JSON**, which is what the editor natively produces and consumes, eliminating the editor's per-edit markdown round-trip. Markdown files under `.flow/data/` are imported once at bootstrap and written out only by an explicit export (and automatically before upgrades/migrations). Existing markdown is never deleted without a timestamped backup.

##### Problem

Today every mutation writes Markdown and refreshes a derived index, and identity/graph membership derives from filesystem paths. That means two stores to keep consistent, path-coupled graph structure, and error-prone markdown/HTML conversion in the editor. File state and index state can disagree.

##### Goals

- One canonical store (`.flow/config/flow.db`) for all content; no live markdown sync.
- Content stored as Editor.js block JSON; the editor reads/writes it directly.
- Fast: reads/writes are DB queries; no rebuild-from-files on open.
- Durable: notes never lost — WAL + `synchronous=FULL`, one transaction per mutation, revision history, integrity checks, backups, import/export.
- Identical behavior across CLI, TUI, service, desktop via `internal/core`.
- Human-readable Markdown export remains first-class for portability and version control.

##### Non-Goals

- Removing markdown support — export/import stay as first-class commands.
- Storing binary attachments inside the DB (they stay on disk, referenced by the DB).
- Multi-writer / network-shared databases (still one local writer).
- Live sync of externally edited markdown files back into the DB.

##### User Experience

- Editing a note is instant; saving writes the DB. Opening a workspace never waits on a file-index rebuild.
- `flow export [--out <dir>]` writes the markdown tree; `flow import [--in <dir>]` loads one. Round-trip is lossless for supported constructs.
- First open of an existing workspace auto-imports `.flow/data`, keeps a timestamped backup of the originals, and only then treats the DB as canonical.
- Before a version upgrade or risky migration, Flow automatically exports to a rollback snapshot first.
- Graph membership, rename, and reparent are DB columns — graph operations cannot strand a document.

##### Architecture

- **Store** owns `.flow/config/flow.db`: schema, transactions, queries, revisions, integrity/backup. The existing `internal/index` schema (`documents`, `edges`, layout, GUI settings) is the starting point and is promoted from projection to the write path; it is renamed/extracted as `internal/store`.
- **Content format**: `documents.body_json` holds Editor.js block data (the codec's `FlowBlock[]`). `internal/markdown` becomes the import/export serializer, converting JSON ↔ markdown (the existing `markdownCodec` logic moves server-side or is mirrored in Go).
- **`internal/workspace`** keeps path/config resolution but no longer owns content reads/writes.
- **`internal/core`** orchestrates DB transactions; `cmd/flow`, `internal/httpapi`, `internal/desktop` stay thin adapters.
- **CLI/TUI** read/write JSON: `flow node read`/`content` render markdown (derived) for humans, while programmatic access and edits operate on JSON.
- **Frontend** is unchanged at the contract level (it already reads/writes documents via the API); the editor stops round-tripping through files and loads/saves block JSON.

##### Data And Interfaces

- `documents` (canonical): `id`, `type`, `graph`, `feature_slug`, `title`, `description`, `body_json`, `tags`, `status`, command fields, `created_at`/`updated_at`, `content_format`.
- New `document_revisions`: append-on-save snapshots (id, document_id, body_json, timestamp) for undo/restore and audit.
- New `attachments` metadata (path, document_id, mime) so orphan detection survives losing the file tree.
- New CLI: `flow export`, `flow import` (existing surface commands otherwise unchanged).
- HTTP/Wails API shape is unchanged for the frontend.

##### Control Flow

- **Mutation:** validate → `BEGIN` → write DB → `COMMIT` → return read model. No file write, no index refresh.
- **Read:** query DB directly; no rebuild. Markdown is rendered on demand for display/export.
- **Bootstrap:** DB missing + markdown present → back up `data/` → import JSON → mark canonical. DB missing + no markdown → empty workspace.
- **Pre-upgrade:** export to a rollback snapshot, then run the upgrade/migration.
- **Export:** read DB → serialize markdown tree (atomic, temp-then-rename).

##### Edge Cases And Failure Modes

- Import conflict on an existing id → keep the newer `updated_at`, log a warning, keep the backup.
- Corrupted/locked DB → startup integrity check; `busy_timeout` for concurrent processes; restore path from latest backup/export.
- Editor save failure → the last-good durability contract is preserved (now last-good-in-DB).
- Attachments: files remain on disk; DB tracks references so orphans are detectable.
- Unsupported markdown constructs on import → stored verbatim (the codec's raw-block fallback guarantees the JSON keeps the source).

##### Testing Strategy

- Store unit tests: CRUD, transactions, revisions, integrity check, backup/restore.
- Import→export→import round-trip golden tests over the real `.flow/data` tree.
- Full existing Go and frontend suites run against DB-backed fixtures (replacing filesystem fixtures).
- Failure-injection tests: kill mid-write, restore from export snapshot, simulate DB lock.
- Pre-upgrade export test: an upgrade path produces a rollback snapshot before mutating.

##### Risks And Tradeoffs

- Content leaves git-diffable files by default — mitigated by export (export can be scripted/committed).
- External edits to markdown files are no longer picked up — explicitly accepted.
- JSON-only content makes hand-editing the DB impractical — mitigated by `flow export`/`import` and markdown rendering for display.
- Large, staged migration; the DB must prove import correctness before markdown stops being read.
- Staged plan: (1) store package + `flow.db` schema + revisions; (2) JSON import/export + codec port; (3) flip read/write path in `internal/core`; (4) route CLI/TUI/service/desktop to the store; (5) editor save path uses block JSON; (6) stop reading files, keep export + pre-upgrade snapshot.

##### Open Questions

- None blocking.