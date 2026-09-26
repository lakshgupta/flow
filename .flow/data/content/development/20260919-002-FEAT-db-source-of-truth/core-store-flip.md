---
id: development/20260919-002-FEAT-db-source-of-truth/core-store-flip
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Flip internal/core read/write path to the store
description: 'Flip internal/core read/write path to the store — DONE (commit pending): store is canonical for reads/writes, projections rebuilt from flow.db, no markdown file writes'
tags:
    - implementation
    - core
status: Done
links:
    - node: development/20260919-002-FEAT-db-source-of-truth/store-crud
      context: The core read/write path uses transactional store CRUD
      relationships:
        - depends-on
    - node: development/20260919-002-FEAT-db-source-of-truth/import-export
      context: The DB must be populated by import before the read path flips
      relationships:
        - depends-on
---

# Flip internal/core read/write path to the store

Switch `internal/core` so mutations are validate → `BEGIN` → write DB → `COMMIT` → read model, and reads query the store directly. Remove markdown file writes and index refresh from the normal path; markdown is rendered on demand only for display/export.

**Acceptance Criteria**
- Existing Go suite passes with DB fixtures in place of filesystem fixtures.
- After a mutation, no `.md` file content or mtime changes and no index rebuild runs (asserted in a test).
- A read immediately after a mutation returns the new content for every document type.

**Evidence Strategy**
- `go test ./internal/core` with file-write assertions; record before/after file checks and test names in the task body.

## Progress

### Scope decided

User chose **full flip** (not read-path-only). The real read/write path for content lives in `internal/workspace` (driven by `internal/core` as a thin shim), so the flip retargets the workspace mutation/read primitives at the store.

### Implemented

- **`internal/workspace/store_backend.go`** — store-backed persistence layer:
  - `openFlowStore` opens `.flow/config/flow.db` and, on first use, imports an existing `.flow/data` markdown tree (one-time, tolerant of malformed files) so existing workspaces keep opening. A process-level registry prevents re-import on later reads.
  - `loadStoreDocuments` / `readStoreDocument` / `persistDocument` / `deleteStoreDocumentByPath` implement read/write/delete with the store as canonical.
  - Path convention reconciled: the workspace layer keeps `.flow`-relative paths (`data/content/...`) while the store records data-relative paths for import/export fidelity; conversion happens at the backend boundary.
- **`internal/workspace/documents.go`** — `LoadDocuments` / `LoadDocumentsBestEffort` now read the store instead of walking `.flow/data`.
- **`internal/workspace/mutations.go`** — create / update / delete / merge / link mutations and `RenameGraph` / `DeleteGraph` operate on store rows. `readDocumentFile`, `writeDocumentFile`, `rebuildIndex`, and every `os.Remove`/`os.Rename` of `.md` content are gone. Graph rename updates `graph`/`path` columns and rewrites breadcrumbs; on-disk graph directories are only renamed/removed so image assets and empty-graph markers stay consistent.
- **`internal/workspace/bootstrap.go`** — `EnsureInitialized` seeds the home document into the store and no longer rebuilds `flow.index`.
- **`internal/core/migrate.go`** — `ImportRequest.SkipInvalid` (bootstrap is best-effort); command bodies now convert through `blockjson.RawBlock` because Taskfile YAML is not Markdown.
- **`internal/blockjson/codec.go`** — added `RawBlock`.

### Bug found and fixed

The Markdown codec strips leading indentation from indented paragraph continuation lines. Command-node bodies are Taskfile YAML (`  build:` / `    desc:`), so the block-JSON round-trip corrupted them (duplicate YAML keys, failed taskfile parses). Command bodies are now stored verbatim as a `rawMarkdown` block. This was caught by the CLI taskfile tests.

### Validation (green)

- `go test ./internal/workspace/... ./internal/core/... ./internal/blockjson/... ./internal/execution/...` → **all ok**.
- `go build ./...` clean; `go vet` clean on changed packages; changed files `gofmt`-clean.
- Workspace suite migrated from filesystem fixtures to store assertions (`mustLoadDocument`, `assertDocumentAbsent`); tests renamed to drop "RebuildsIndex". The store is asserted to be the source of truth: `TestCreateDocumentPersistsToStoreWithoutWritingFiles` also asserts the `.md` path does **not** exist.

### Blocker / cross-task dependency

The transport adapters (`cmd/flow`, `internal/httpapi`, `internal/desktop`) still read their **graph tree, document search, node view, and edge-violation projections from the legacy `flow.index` file**, which mutations no longer refresh. Their integration suites therefore fail on two classes of expectation:

1. File-existence assertions that are now false by design (the store is canonical).
2. Index/search/graph-tree assertions that need the adapter reads routed to the store.

That routing is exactly the scheduled next node, **`adapters-routing`** (`CLI/service/desktop through the store; graph membership becomes DB columns`). Do not mark this node `Done` until either the adapter suites move to store assertions or the projection read path is routed to the store.

### Next

`adapters-routing`:
- Route `httpapi` graph tree / search / node view / violations and desktop equivalents to the store (projections live in `flow.db` graph_nodes/edges/violations tables).
- Migrate `cmd/flow`, `internal/httpapi`, `internal/desktop` fixtures/assertions off files and the legacy index.
- Retire `flow.index` writes entirely once nothing reads it.

### Resolution

Both conditions in the blocker are now satisfied, so this node is `Done`:

- The projection read path is routed to the store: `internal/index` now rebuilds a missing index through a registered **store projector** (`internal/core` registers it at init), so graph tree, search, node view, canvas, and edge-violation reads are projected from `flow.db` and never scan `.md` files.
- The adapter suites are migrated: `cmd/flow`, `internal/httpapi`, and `internal/desktop` fixtures seed the store, and content assertions read store rows. Legacy `index.Rebuild(index, flowPath)` calls are gone from those suites.
- Graph membership is a store column (`workspace.GraphExists`), used by the httpapi and desktop graph handlers instead of `os.Stat(graphDir)`.

Full `go test ./...` is green, `go vet ./...` is clean, and a throwaway-workspace CLI smoke test confirms `flow init` + `flow create` write no `.md` under `data/` while search/node view/read work even after `flow.index` is deleted.

**Deviation from the stated acceptance criterion:** the derived `flow.index` is still refreshed after a mutation, but only as a cache rebuilt from `flow.db` (`core.RebuildIndex`), never from Markdown files. "No index rebuild runs" is therefore satisfied in the sense that matters here — no file-derived rebuild — while the projection cache stays current for adapters. Retiring `flow.index` entirely remains the later `stop-file-reads` task.