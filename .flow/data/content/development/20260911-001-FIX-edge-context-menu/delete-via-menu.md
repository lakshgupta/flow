---
id: development/20260911-001-FIX-edge-context-menu/delete-via-menu
type: task
graph: development/20260911-001-FIX-edge-context-menu
title: Open context menu on edge right-click instead of instant delete
description: 'Replace instant edge deletion on right-click with a context menu offering Delete (status: Done)'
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

- graphCanvasOverlayController.ts: add edgeContextMenu state { x, y, edgeId } and actions openEdgeContextMenu / closeEdgeContextMenu.
- useGraphCanvasSurfaceActions.ts: add open/close bridges plus a deleteEdgeContextMenuEdge bridge that closes the menu and routes through the existing handleDeleteEdge(sourceId, targetId) path.
- GraphCanvasOverlayEdges.tsx: onContextMenu opens the menu (shell-relative coordinates) instead of calling handleDeleteEdge.
- GraphCanvasSurface.tsx: onEdgeContextMenu opens the same menu instead of calling deleteEdgeFromId.
- GraphCanvasOverlayInteraction.tsx: render the menu styled like the node context menu with a destructive Delete item; close on Escape and on every action; pane click / other menus opening should already reset it via the shared close path.

Acceptance Criteria:
- Right-clicking an editable canvas edge opens a context menu instead of deleting the edge.
- The menu contains a destructive Delete option that removes the edge via the existing delete bridge.
- Reference (non-editable) edges still show no context menu, matching current behavior.
- The menu closes on pane click, Escape, and after choosing an action.

Evidence Strategy: npm run typecheck passes; vitest run passes including a new GraphCanvasOverlayEdges test asserting the context menu opens and that Delete invokes handleDeleteEdge with the edge's source/target.