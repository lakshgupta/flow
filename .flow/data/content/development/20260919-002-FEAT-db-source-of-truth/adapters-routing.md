---
id: development/20260919-002-FEAT-db-source-of-truth/adapters-routing
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Route CLI, service, and desktop through the store
description: 'Route CLI, service, and desktop through the store — DONE (commit pending): index projections store-sourced (no .md scan), graph membership via store columns, archives export from store, cmd/httpapi/desktop suites store-seeded, full go test exit 0'
tags:
    - implementation
    - adapters
status: Done
links:
    - node: development/20260919-002-FEAT-db-source-of-truth/core-store-flip
      context: Adapters call the flipped core store path
      relationships:
        - depends-on
---

# Route CLI, service, and desktop through the store

Point `cmd/flow`, `internal/httpapi`, and `internal/desktop` at the store via `internal/core`, keeping the HTTP/Wails API shapes the frontend already consumes. Replace path-derived graph membership with DB columns so rename/reparent update rows rather than moving files.

**Acceptance Criteria**
- CLI create/update/delete/search/node/run commands operate against `flow.db` only.
- HTTP document/graph/canvas endpoints return the same response shapes as before (contract tests green).
- Rename and reparent change DB rows and no filesystem paths (test asserts no `.md` move).

**Evidence Strategy**
- `go test ./cmd/flow ./internal/httpapi ./internal/desktop`; record the rename/reparent test and contract-test results in the task body.

**Evidence**

_Read path is store-sourced (no Markdown scan)._
- `internal/index/search.go`: added `SetStoreProjector` + `rebuildProjection`. The lazy missing-index rebuild inside `ensureIndexExists` now calls the registered store projector instead of `Rebuild` (the legacy `.md` scanner), so every adapter read path — graph tree, search, node view, canvas, edge violations, GUI/layout workspace reads — is projected from `flow.db`. The file scanner remains only as the fallback for index-package unit tests.
- `internal/core/index.go`: `init()` registers the projector with `index.SetStoreProjector(...)`, so any binary importing `internal/core` (CLI, httpapi, desktop) never rebuilds a projection from files.

_Graph membership became a store column._
- `internal/workspace/mutations.go`: new `GraphExists(root, graphPath)` — a graph exists when a stored document lives in it, in a nested graph, or when the graph is an ancestor of a stored document's graph; an on-disk directory still counts so an empty `flow create-graph` directory stays discoverable.
- `internal/httpapi/server.go`: `handleCreateGraphFiles`, `handleUpdateGraphColor`, `handleUpdateGraphCanvasDisabled`, and `handleDownloadGraphArchive` now use `graphExists` instead of `os.Stat(graphDir)`.
- `internal/desktop/backend.go`: `requireGraphDirectory` → `requireGraph`, delegating to `workspace.GraphExists` (graph-file-note and graph-color/canvas paths).

_Archives now export from the store (content-loss fix)._
- `internal/httpapi/server.go`: `storedArchiveDocuments` renders every store document to Markdown; `buildWorkspaceArchive` and `buildGraphArchive` emit those entries (de-duplicated against disk) and then add on-disk files (config, image assets). Previously the archives walked `.flow` only, so a store-only workspace downloaded without any documents.

_Test suites migrated off files and the legacy index._
- `internal/httpapi/server_test.go`: `writeWorkspaceDocument` seeds `flow.db` (no `.md` write) via `core.StoreDocumentFromMarkdown` + `store.CreateDocument`; added `writeStoredHomeBodyForTest`/`writeStoredHomeTitleAndBodyForTest`, `seedMalformedStoredDocumentForTest`, and `writeWorkspaceMarkdownFile` for the archive/asset tests that legitimately touch disk. All 12 `index.Rebuild(index, flow)` calls → `core.RebuildIndex`. Rename test now asserts store rows moved and **no** `.md` was written; the degraded-tree test seeds an undecodable store row instead of a broken `.md`.
- `internal/desktop/backend_test.go`, `internal/desktop/app_test.go`: `writeDesktopBackendDocument` seeds the store; `index.Rebuild` → `core.RebuildIndex`; graph rename test asserts store paths (old path absent, renamed path present) and that no `.md` file was created.
- `cmd/flow/main_test.go`: `writeDocumentForTest` seeds the store. `TestFlowInitCreatesWorkspaceFilesWithoutChangingMarkdown` and `cmd/flow/migrate_test.go` keep writing Markdown on purpose — they are the one-time import/export contract.
- `internal/workspace/mutations_test.go`: `writeMutationDocument` seeds the store; 10 `index.Rebuild` calls → in-package store-backed `rebuildIndex`; three blocked-mutation tests assert the store row survives instead of `os.Stat` on a `.md`.
- `internal/workspace/documents_test.go` keeps its hand-written Markdown fixtures: they exercise the one-time bootstrap import and malformed-at-import skip.

_Run-output persistence race._
- `internal/execution/taskfile.go`: `finish` now commits the terminal state before running `OnComplete` (output persistence) and notifies subscribers only afterwards, so a run observed as terminal always has its output already persisted; `complete` removed. `TestCommandRunStreamEmitsTerminalSnapshotAndCloses` now waits for persistence so cleanup cannot race the background write.

**Validation**
- `go test ./cmd/flow ./internal/httpapi ./internal/desktop ./internal/workspace ./internal/execution ./internal/core ./internal/blockjson` → all `ok`.
- Full `go test ./...` → exit 0; `go test ./internal/httpapi -count=2` → ok; `go vet ./...` clean; `gofmt` clean on every changed file.
- New `TestNewMuxProjectionsRebuildFromStoreWithoutMarkdown`: deletes `flow.index`, asserts `data/content` holds no Markdown, then confirms graph tree, search, node view, and edge violations all resolve from the store.
- End-to-end CLI smoke in a throwaway workspace (`flow init` → `create note`): `.flow/config/flow.db` + `flow.index` exist and `data/` holds **zero** `.md` files; with `flow.index` deleted, `flow search`, `flow node list`, `flow node read`, and `flow node content` all still return the stored document.