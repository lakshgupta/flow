---
id: development/20260911-001-FIX-edge-context-menu/delete-via-menu
type: task
graph: development/20260911-001-FIX-edge-context-menu
title: Open context menu on edge right-click instead of instant delete
description: 'Replace instant edge deletion on right-click with a context menu offering Delete (status: Done, commit: 9db59fa)'
tags:
    - implementation
status: Done
links:
    - node: development/20260911-001-FIX-edge-context-menu/root
      context: Task tracks the fix recorded in the fix-stream note
      relationships:
        - relates-to
---

Implement the fix in frontend/src/components:

- graphCanvasOverlayController.ts: add edgeContextMenu state { x, y, edgeId } and actions openEdgeContextMenu / closeEdgeContextMenu / deleteEdgeFromContextMenu.
- useGraphCanvasSurfaceActions.ts: open/close bridges plus a delete bridge that closes the menu and routes through the existing handleDeleteEdge(sourceId, targetId) path.
- GraphCanvasOverlayEdges.tsx: onContextMenu opens the menu instead of calling handleDeleteEdge; takes optional graphCanvasShellRef and converts to shell-relative coordinates.
- GraphCanvasSurface.tsx: onEdgeContextMenu opens the same menu; shell ref passed to the edges overlay; deleteEdgeFromId surface action removed.
- GraphCanvasOverlayInteraction.tsx: edge context menu with destructive Delete edge entry; closes on Escape, pane click, close button, and after actions.
- Highlight: graphCanvasEdgeVisualState isDeletePending renders destructive stroke/marker/glow on the targeted edge in both render layers (buildGraphCanvasFlowEdges deletePendingEdgeId param, App.tsx passes edgeContextMenu?.edgeId).

Acceptance Criteria:
- Right-clicking an editable canvas edge opens a context menu instead of deleting the edge.
- The menu contains a destructive Delete option that removes the edge via the existing delete bridge.
- Reference (non-editable) edges show no context menu, matching current behavior.
- The menu closes on pane click, Escape, and after choosing an action.
- The targeted edge is visually highlighted while the menu is open.
- The menu appears at the cursor (shell-relative coordinates).

Evidence: npx tsc --noEmit -p tsconfig.json clean; vitest run full frontend suite 42 files / 371 tests passed (commit: 9db59fa)