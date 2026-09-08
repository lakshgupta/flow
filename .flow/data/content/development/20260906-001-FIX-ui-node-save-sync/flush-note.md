---
id: development/20260906-001-FIX-ui-node-save-sync/flush-note
type: note
graph: development/20260906-001-FIX-ui-node-save-sync
title: Node edits lost on UI teardown — root cause and fix
description: 'Root cause: UI actions unmount the active editor without flushing its live content. Fixed across 600c2a0 (core) and 338a5af (rename flush + dirty-form-state check); settings work committed separately as 120dde8.'
tags:
    - fix
    - autosave
---

## Root Cause

UI actions that unmount the active editor (close button, expand toggles, tab switches, opening a document in the center thread, canvas overlay teardown) never flushed live editor content. Draft title/description values in the canvas overlay only committed on blur or Enter; the right-rail document editor only autosaved on a debounce timer that unmount cancelled. Unsaved edits were silently dropped.

## Fix Decision

Funnel every teardown path through the existing flush helpers (flushAllPendingSaves, flushPendingActiveEditorSave, syncDocumentBodyFromActiveEditor) while the editors are still mounted:

- handleCloseContextPanel (right-rail close button) flushes before clearing the panel.
- closeDocumentThreadFrom flushes all pending saves plus per-panel saves for every panel being torn down.
- toggleThreadExpanded, togglePanelExpandMode, toggleRightRailMaximized flush before expanding/un-expanding.
- toggleRightPanel (tab switches), collapseRightRail, handleDateOpen, openDocumentInCenter, openDocumentInThreadFromSource flush before switching surfaces.
- collapseDocumentRightRailIfOpen is now async and flushes before collapsing.
- Graph rename, graph delete, and GUI stop flush first since they remount canvas/backend.
- GraphCanvasOverlayNodes commits outstanding title/description drafts in an unmount cleanup effect, reading drafts from refs to avoid stale closures.
- flushAllPendingSaves now also saves the active document when its form state is dirty vs the persisted document (covers title/description/status/tag/graph/color edits that never schedule their own autosave timer). documentFormStateIsDirty normalizes optional fields so pristine states compare equal.

The collapse itself stays synchronous: the rail must hide within the same click; persistence is fire-and-forget in the background.

## Risk Notes

- Saves during teardown are fire-and-forget promises: a backend error still surfaces through existing mutation-error state.
- documentFormStateIsDirty compares join("\n") tags against the raw form-state field; any future field added to DocumentFormState must be added to the comparison.

## Validation

- npm test (frontend): 41 files, 327/327 tests pass, including new unmount-commit tests for overlay title and description drafts.
- npx tsc --noEmit: clean for all changed files. Pre-existing errors in src/lib/api.test.ts (global name, Response cast) are untouched by this fix.