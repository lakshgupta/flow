/**
 * Viewport culling for the canvas card overlay.
 *
 * The canvas keeps every node in state (edges, frames and sections need the
 * full geometry), but mounting a card per node does not scale to hundreds of
 * cards. These helpers turn the React Flow viewport into a world-space rectangle
 * so the overlay only mounts the cards that can actually be seen, plus a margin
 * so panning reveals cards before they reach the edge.
 */

export type CanvasViewRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export type CanvasCullNode = {
  id: string;
  position: { x: number; y: number };
  width?: number | null;
  height?: number | null;
};

/** Screen-space margin added around the viewport before culling. */
export const CANVAS_CULL_OVERSCAN_PX = 400;

/**
 * canvasViewportWorldRect converts a React Flow viewport (`{x,y,zoom}`, screen
 * pixels) and the shell size into the world rectangle currently on screen.
 */
export function canvasViewportWorldRect(
  viewport: { x: number; y: number; zoom: number },
  width: number,
  height: number,
  overscanPx: number = CANVAS_CULL_OVERSCAN_PX,
): CanvasViewRect {
  const zoom = viewport.zoom > 0 ? viewport.zoom : 1;
  const margin = Math.max(0, overscanPx) / zoom;

  // `+ 0` normalizes -0 (from a zero offset) while leaving NaN untouched.
  return {
    left: -viewport.x / zoom - margin + 0,
    top: -viewport.y / zoom - margin + 0,
    right: (width - viewport.x) / zoom + margin + 0,
    bottom: (height - viewport.y) / zoom + margin + 0,
  };
}

/**
 * cullGraphCanvasNodes keeps the nodes whose rectangle intersects the view
 * rectangle. `id` is carried through untouched so callers can use the result
 * for rendering while keeping the full list for edge geometry.
 */
export function cullGraphCanvasNodes<T extends CanvasCullNode>(
  nodes: T[],
  rect: CanvasViewRect,
): T[] {
  if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top)
    || !Number.isFinite(rect.right) || !Number.isFinite(rect.bottom)) {
    return nodes;
  }

  return nodes.filter((node) => {
    const left = node.position.x;
    const top = node.position.y;
    const right = left + Math.max(0, node.width ?? 0);
    const bottom = top + Math.max(0, node.height ?? 0);

    return left <= rect.right
      && right >= rect.left
      && top <= rect.bottom
      && bottom >= rect.top;
  });
}
