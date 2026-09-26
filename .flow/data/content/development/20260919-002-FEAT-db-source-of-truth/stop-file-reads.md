---
id: development/20260919-002-FEAT-db-source-of-truth/stop-file-reads
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Stop reading markdown files on the normal path
description: Markdown is export/import only; discovery, graph membership, and reads come from the store
tags:
    - implementation
    - migration
status: Done
links:
    - node: development/20260919-002-FEAT-db-source-of-truth/adapters-routing
      context: File reads can stop only once all adapters use the store
      relationships:
        - depends-on
    - node: development/20260919-002-FEAT-db-source-of-truth/editor-blockjson
      context: Markdown is no longer read once the editor loads and saves JSON
      relationships:
        - depends-on
    - node: development/20260919-002-FEAT-db-source-of-truth/pre-upgrade-export
      context: Safe file-read shutdown requires upgrade rollback snapshots
      relationships:
        - depends-on
---

# Stop reading markdown files on the normal path

Make the store the only read path during normal operation: discovery, graph membership, and content all come from `flow.db`. Markdown is produced only by `flow export` (and read only by `flow import`).

**Acceptance Criteria**
- Removing or renaming `.flow/data` does not change content served by CLI or API (test mutates the data dir and re-reads).
- Full Go and frontend suites pass with DB fixtures; no normal-path reader of `.flow/data` remains (grep evidence).
- `flow import`/`flow export` remain the only markdown file readers/writers.

**Evidence Strategy**
- `go test ./...`, `cd frontend && npx vitest run`, and a recorded grep for `.flow/data` readers in non-import/export code.

## Implementation

- **Derived index can no longer be rebuilt from files.** `internal/index` `rebuildProjection` now returns an error when no store projector is registered (instead of falling back to scanning `.flow/data`). `internal/core` registers the store projector at init, so every real binary rebuilds the derived index from `flow.db`; the legacy file scanner (`Rebuild`) is reachable only from index-package tests.
- **Desktop home reads the store.** `desktop.Backend.GraphTree` now calls the new `workspace.LoadHomeDocument` (store row, default home when absent) instead of `readHomeDocument(.flow/data/home.md)`; the file-reading helper was deleted.
- **Archives never read markdown from disk.** `httpapi.addDiskEntries` skips `.md` files: documents are rendered from the store and written first, and disk contributes only assets/config, so a stale `.flow/data` backup tree is never a content source.
- **Dead file I/O removed.** `cmd/flow`'s unused `resolveDocumentFilePath`/`readDocumentFile`/`writeDocumentFile`/`validateWorkspaceMutation` and `httpapi.parseHomeResponse` (last non-import markdown parser) were deleted.

## Evidence
- `go test ./...` → all packages pass; `go vet ./...` and `gofmt` clean on changed files.
- New tests:
  - `internal/workspace` `TestLoadDocumentsIgnoresMarkdownTree`: seeds the store, writes a decoy `.flow/data/content/decoy.md`, renames `.flow/data` away, and asserts `LoadDocumentsBestEffort` / `LoadHomeDocument` are unchanged.
  - `internal/httpapi` `TestNewMuxReadsContentWithoutMarkdownTree`: captures document/home/search responses, renames `.flow/data` away, and asserts document, home, and search responses are unchanged.
  - `internal/index` `TestSearchWorkspaceRefusesMarkdownRebuildWithoutProjector`: a missing index with no projector is an error and no index is built from files; the implicit-rebuild/concurrency tests now register a test projector (non-parallel, global-state scoped) so the projector seam stays covered.
- Frontend: `cd frontend && npx vitest run` → 32 files, 331 tests passed (unchanged; no frontend code touched).
- Grep evidence (normal-path packages, non-test, excluding `internal/core/migrate.go` import/export):
  - `grep -rn "ParseDocument\|ParseHomeDocument\|collectMarkdownFiles\|LooksLikeFlowDocument" internal/core internal/workspace internal/httpapi internal/desktop cmd/flow --include=*.go | grep -v _test | grep -v migrate.go` → **(none)**.
  - Remaining `os.ReadFile` under those packages reads config/version/ignore/locator files, user-selected upload files, served asset attachments, and AGENTS.md — never `.flow/data` markdown.
  - `internal/index/bootstrap.go` still contains the legacy scanner, but its only caller is the test-only projector shim and directly-called tests; `rebuildProjection` refuses to scan files.