---
id: development/20260919-002-FEAT-db-source-of-truth/import-export
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Add flow import and flow export with bootstrap migration
description: flow import/export with atomic export, backup, bootstrap migration, and a fixed-point golden test over the real corpus — DONE
tags:
    - implementation
    - migration
status: Done
links:
    - node: development/20260919-002-FEAT-db-source-of-truth/store-crud
      context: Import/export persists through transactional CRUD
      relationships:
        - depends-on
    - node: development/20260919-002-FEAT-db-source-of-truth/codec-port
      context: Import/export converts markdown via the Go block-JSON codec
      relationships:
        - depends-on
---

# Add flow import and flow export with bootstrap migration

Implement `flow import --in <dir>` (markdown tree → block JSON → store) and `flow export --out <dir>` (store → markdown tree, atomic temp-then-rename). On first canonical use of an existing workspace, auto-import `.flow/data` after writing a timestamped backup; never delete originals during import.

**Acceptance Criteria**
- Golden test: import the real `.flow/data`, export, then import the exported tree again → identical document count and byte-identical `body_json` per document.
- Import writes a timestamped backup of the originals before marking the DB canonical; originals remain untouched.
- An injected failure during export leaves no partial tree (temp dir discarded).
- `flow import --help` and `flow export --help` work.

**Evidence Strategy**
- `go test ./internal/core -run 'TestImportExport|TestBootstrapImport'`; record round-trip diff, backup directory listing, and atomicity test in the task body.

## Evidence

**Added `internal/core/migrate.go`** — `ImportWorkspace` (walk `.flow/data`, `markdown.ParseDocument` → `blockjson.MarkdownToBlocks` → store upsert; preserves `path` + frontmatter JSON so export restores unmodeled fields), `ExportWorkspace` (render every document, write to a temp sibling dir, then replace `OutDir` with `os.Rename`), `BootstrapWorkspace` (imports only when the store is empty and the tree has markdown), timestamped tree backup, and `copyTree`.

**Added `cmd/flow/migrate.go`** — `flow [-g] import [--in <dir>] [--store <path>] [--no-backup]` (defaults to the workspace `.flow/data` → `.flow/config/flow.db`, backup under `.flow/config/backups`) and `flow [-g] export --out <dir> [--store <path>]`; registered in `subcommandRunners` with help entries in `root`/`import`/`export` help.

**Codec fixed-point fixes found by the golden test (all in `internal/blockjson`):**
- Nested fenced/indented code inside list items was *dropped* (code bodies live in line segments, not text nodes). Now preserved.
- Inline code containing backticks serialized with a single backtick fence (`` ` ``` ` ``) and stopped re-parsing. `codeSpan` now picks a fence longer than any internal run and pads per CommonMark; `collapseRedundantSpaces` was made fence-aware.
- Setext headings were re-emitted as ATX, dropping the `---` underline and splitting multi-line text into separate blocks. They now fall back to a verbatim `rawMarkdown` block including the underline.
- Image blocks with empty alt became `![image](...)` (the frontend's cosmetic default), changing `body_json` each cycle. Alt is now emitted verbatim.

**Validation**
- `go test ./internal/core -run 'TestImportExport|Import|Export|Bootstrap'` → ok. `TestGoldenReimportPreservesBodyJSON` runs over the **real `.flow/data` (381 documents)**: import → export → re-import yields the same document count and byte-identical `body_json` per document. `TestExportImportExportIsIdempotent` proves the tree is a fixed point; `TestImportPreservesNestedCodeInListItems`; `TestImportWorkspaceBacksUpOriginals` (backup matches originals, originals untouched); `TestBootstrapWorkspaceImportsOnce` / `NoMarkdownIsNoop`; `TestExportFailureLeavesPreviousTreeUntouched` (sentinel file intact, no `.flow-export-*` temp dirs left).
- `go test ./cmd/flow -run 'Import|Export'` → ok. CLI round-trip, `import`/`export --help`, and `export` without `--out` rejected.
- `go test ./internal/blockjson` → ok (new `TestInlineCodeWithBackticksUsesALongerFence`, `TestSetextHeadingStaysVerbatim`, `TestNestedCodeInListItemKeepsItsBody`).
- `go vet ./...` clean; `gofmt` clean on changed files; full `go test ./...` → exit 0.
- Import/export is idempotence-critical, so the migration conformance property is: **export(import(export(import(x)))) == export(import(x))**, verified over the whole real corpus.
- Loose end: `core.BootstrapWorkspace` is implemented and tested but not yet wired into a surface — invoking it before the `core-store-flip` read path lands would create an inert `flow.db`. Wiring happens with that task.
- Deliberate deviation from the frontend codec: Go emits image alt text verbatim instead of defaulting to `image`, so empty-alt images round-trip (frontend test still asserts the old default).