---
id: development/20260906-002-FIX-pdf-export-entrypoints/flush-note
type: note
graph: development/20260906-002-FIX-pdf-export-entrypoints
title: PDF export missing entry points — root cause and fix
description: 'PDF export code was never removed; two designed entry points were never implemented. Root cause, fix decision, and validation recorded in body. (commit: d0a81e0)'
tags:
    - fix
    - pdf-export
---

## Root Cause

PDF export was never removed from the codebase. The library (frontend/src/lib/exportPdf.ts with printNodesAsPdf), its unit tests, and the content-tree / canvas multi-select entry points are all intact and pass tests. Git history confirms printNodesAsPdf was only ever added (02ff56f), never deleted.

The user-visible gap: the approved design design/20260822-006-FEAT-pdf-export promised four v1 entry points — node card menu, central editor header menu, content-tree menus, and canvas selection — but the original implementation shipped only the last two. Users looking for export where the design said it would be (node card, editor header) concluded the feature was removed.

## Fix Decision

Implement the two missing designed entry points, reusing the existing printNodesAsPdf library:

1. Node card context menu (GraphCanvasOverlayInteraction): new Export as PDF entry between the color picker and Delete. New exportNodePdf action on GraphCanvasOverlayActions, bridged through useGraphCanvasSurfaceActions (exportNodePdfBridge closes the menu then calls handleExportNodePdf), implemented in App.tsx alongside handleCanvasDeleteNode.

2. Editor header export button (DocumentEditorPane): a Printer button next to Delete in the pane header, shown only when a document is selected. Serves both the right-rail editor and the center thread editor (the pane is shared via RightSidebarPanel). Wired as exportPdf action through useRightRailDocumentActions (exportSelectedDocumentPdf) and useThreadPanelActions (exportSelectedDocumentPdf), both resolving the active document from selectedDocumentRef in App.tsx via handleExportSelectedDocumentPdf.

No changes to exportPdf.ts itself; the print-to-PDF flow (hidden iframe, print dialog, sanitized filename) is unchanged.

## Risk Notes

- printNodesAsPdf fetches each document body via /api/documents at export time, so unsaved editor edits are not included; the autosave flush work from 20260906-001 mitigates staleness for the selected document but a just-typed character could miss the export. Accepted: exports reflect persisted state, consistent with the other entry points.
- The browser print dialog remains the PDF generator (by design, v1 non-goal to build a custom exporter).

## Validation

- npx vitest run: 41 files, 330/330 tests pass, including new coverage: node context menu Export as PDF fires exportNodePdf with the node id; editor header export button calls actions.exportPdf and is hidden when no document is selected.
- npx tsc --noEmit: clean for all changed files (pre-existing errors in src/lib/api.test.ts remain, untouched).