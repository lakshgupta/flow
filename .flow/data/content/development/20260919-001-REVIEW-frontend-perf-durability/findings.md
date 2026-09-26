---
id: development/20260919-001-REVIEW-frontend-perf-durability/findings
type: note
graph: development/20260919-001-REVIEW-frontend-perf-durability
title: 'Review findings: canvas, editor, durability'
description: Findings from frontend perf/durability review — severity ordered
tags:
    - review
    - findings
---


## Findings (severity ordered)

1. HIGH (architecture/perf, canvas): App.tsx calls useViewport() at the app root (line ~305). Every pan/zoom frame re-renders the entire 5.7k-line App — sidebar, editors, panels — not just the canvas overlay. Fix: overlays subscribe via useViewport() themselves; App keeps only a ref synced by a tiny bridge component; handlers read the ref.

2. HIGH (perf, canvas): every pointermove during node drag and every selection change rebuilds ALL node objects (buildGraphCanvasFlowNodes maps all nodes, recreates data + invisible ghost nodes + label elements), so the whole overlay re-renders per frame. Fix: per-node WeakMap build cache (identity-stable when inputs unchanged) + memoized overlay node row component so only the dragged node re-renders.

3. MEDIUM (perf, editor): RichTextEditor computes renderedHTML = markdownToHTML(value) via useMemo on every value change — including autosave echoes that are then discarded by the sync effect. Wasted full-document parse per save on large docs. Fix: compute lazily only when a genuine external push is needed; keep identical-HTML skip guard to preserve selection.

4. LOW (legacy): RightRailViolationsPanelProps.onClose marked @deprecated 'kept for compatibility' — remove if unused.

5. Durability: PASS. Debounce 400ms + 4s max-gap bound unsaved window; teardown flushes on every unmount path; pagehide/visibilitychange flush uses keepalive fetch sized <= KEEPALIVE_MAX_BODY_BYTES; Wails binding path tested (App.test.tsx:1990). No changes needed.

6. Modularity: PASS overall (hooks/actions pattern, overlay controller). App.tsx is oversized but decomposition is out of scope for this pass.
