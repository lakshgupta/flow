---
id: development/20260911-001-FIX-edge-context-menu/root
type: note
graph: development/20260911-001-FIX-edge-context-menu
title: Edge right-click deletes instantly — fix stream
description: 'BUG: right-clicking a canvas edge deleted it immediately; now opens a context menu with a Delete option (status: Resolved)'
tags:
    - fix
    - canvas
    - ux
---

Reported issue: right-clicking an edge on the graph canvas deleted the edge immediately. Right-click is a strong signal for a context menu, so a destructive action firing with no confirmation came as a surprise.

Root cause: the SVG hit-area path in GraphCanvasOverlayEdges.tsx (onContextMenu) called handleDeleteEdge directly, and the React Flow surface handler in GraphCanvasSurface.tsx (onEdgeContextMenu) called actions.deleteEdgeFromId directly. Both bypassed any menu or confirmation.

Fix decision: mirror the existing node context-menu pattern. Added edgeContextMenu state {x, y, edgeId} in graphCanvasOverlayController.ts plus openEdgeContextMenu / closeEdgeContextMenu / deleteEdgeFromContextMenu actions. Right-click opens the menu instead of deleting; the menu offers a destructive 'Delete edge' option routing through the existing source/target delete bridge (handleDeleteEdge). Menu is clamped inside the canvas shell like the node menu, closes on Escape, on outside pane click (shared clearCanvasSelection reset), on the close button, and after choosing Delete. Reference (non-link) edges show no menu, matching prior behavior.

Delete-pending highlight (follow-up 1): while the edge context menu is open, the targeted edge is highlighted in destructive red so the user can see which edge would be deleted. Implemented via a new isDeletePending input on graphCanvasEdgeVisualState (frontend/src/lib/graphCanvasUtils.tsx): destructive stroke + error arrow marker + glow + full opacity, outranking node-connection dimming and violation coloring (dash pattern from an existing violation is preserved so violation state stays visible). Wired into both render layers: the overlay SVG (GraphCanvasOverlayEdges passes edgeContextMenu?.edgeId === edge.id) and the React Flow edges (buildGraphCanvasFlowEdges gained deletePendingEdgeId param; App.tsx memo passes edgeContextMenu?.edgeId). Highlight clears automatically when the menu closes since the state drives it.

Menu position fix (follow-up 2): the edge menu appeared far from the cursor because the overlay right-click stored viewport clientX/clientY while the menu is absolutely positioned inside the canvas shell (which is offset by the sidebar/header). GraphCanvasOverlayEdges now accepts an optional graphCanvasShellRef (same prop as GraphCanvasOverlayNodes) and converts event coordinates to shell space via getBoundingClientRect before calling openEdgeContextMenu; falls back to raw viewport coords when the ref is absent (tests, host apps without a shell). GraphCanvasSurface passes the shell ref through.

Changed files: frontend/src/components/graphCanvasOverlayController.ts, GraphCanvasOverlayEdges.tsx, GraphCanvasSurface.tsx, GraphCanvasOverlayInteraction.tsx, frontend/src/hooks/useGraphCanvasSurfaceActions.ts, frontend/src/App.tsx, frontend/src/lib/graphCanvasUtils.tsx, plus tests.

Validation: tsc --noEmit -p tsconfig.json clean; vitest run full frontend suite 42 files / 371 tests passed, including new tests: right-click opens the menu (no delete fired), reference edges open nothing, Delete edge invokes the bridge with the edge id, close button and menu-absence covered, delete-pending visual state (destructive stroke, glow, marker), highlight outranks violation coloring, only the targeted edge is highlighted, shell-relative coordinate conversion (400-260=140, 300-120=180) and viewport-coordinate fallback.

Flow records: task delete-via-menu Done. Commit id to be recorded once the change is committed.