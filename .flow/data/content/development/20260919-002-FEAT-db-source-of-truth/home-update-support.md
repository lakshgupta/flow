---
id: development/20260919-002-FEAT-db-source-of-truth/home-update-support
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Support updating the home document through the CLI and document API
description: 'Medium finding M6: applyDocumentPatch rejects markdown.HomeDocument, so flow node update --id home fails'
tags:
    - fix
    - durability
status: Ready
---

# Support updating the home document through the CLI and document API

Durability review finding **M6**. `workspace.applyDocumentPatch` handles note/task/command but not `markdown.HomeDocument`, so `flow node update --id home …` fails with `unsupported document type markdown.HomeDocument`. The same function backs the generic `PUT /api/documents/:id`; only the GUI's dedicated `/api/home` handler can write home.

**Acceptance Criteria**

- `workspace.applyDocumentPatch` handles `markdown.HomeDocument` (common fields and body), so `flow node update --id home --title/--body …` and `flow update --path .flow/data/home.md …` both succeed.
- The generic `PUT /api/documents/home` succeeds and returns the updated home.
- A test updates home through the workspace patch path and asserts the stored title/body changed and that `LoadHomeDocument` reflects it.
- Full `go test ./...`, `go vet ./...`, and `gofmt` are clean.

**Evidence Strategy**

- Record the CLI command output before/after, the new test result, and the full-suite result. A mutation check should confirm the test fails when the HomeDocument case is removed.

## Context

- Reproduced while recording the durability review: `flow node update --id home --body …` exits non-zero with `error: unsupported document type markdown.HomeDocument`.
- Before the DB flip home was a plain file edited directly, so the missing case was unreachable; now the store is canonical and the CLI is the documented agent path, so the workspace manual cannot be maintained without the GUI.
- The error message also uses `%T` (a Go type name) instead of the document type string; correct that while adding the case.
