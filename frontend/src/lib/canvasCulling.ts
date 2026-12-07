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
 * Screen-space margin used for edges: edge geometry is only rebuilt when the
 * quantized viewport bucket changes, so a wider margin covers the pan that can
 * happen between two buckets.
 */
export const CANVAS_EDGE_CULL_OVERSCAN_PX = 640;

const CANVAS_CULL_PAN_STEP_PX = 200;
const CANVAS_CULL_ZOOM_STEP = 0.02;

/**
 * quantizedCanvasCullKey collapses the viewport into a coarse bucket. Pan or
 * zoom changes inside one bucket reuse the previous cull result, which keeps
 * edge geometry stable across most viewport frames.
 */
export function quantizedCanvasCullKey(
  viewport: { x: number; y: number; zoom: number },
  size: { width: number; height: number },
): string {
  const panStep = CANVAS_CULL_PAN_STEP_PX;
  const zoomStep = CANVAS_CULL_ZOOM_STEP;
  return [
    Math.round(viewport.x / panStep),
    Math.round(viewport.y / panStep),
    Math.round(viewport.zoom / zoomStep),
    Math.round(size.width / panStep),
    Math.round(size.height / panStep),
  ].join("|");
}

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

    return rectsIntersect({ left, top, right, bottom }, rect);
  });
}

/** rectsIntersect reports whether two view rectangles overlap (edge-inclusive). */
export function rectsIntersect(left: CanvasViewRect, right: CanvasViewRect): boolean {
  return left.left <= right.right
    && left.right >= right.left
    && left.top <= right.bottom
    && left.bottom >= right.top;
}

/**
 * cullGraphCanvasEdgeGeometry keeps the edges whose bounding rectangle (both
 * endpoints plus the routing area) intersects the view rectangle, so distant
 * edges are not painted or reconciled at all.
 */
export function cullGraphCanvasEdgeGeometry<T extends { bounds: CanvasViewRect }>(
  geometry: T[],
  rect: CanvasViewRect,
): T[] {
  if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top)
    || !Number.isFinite(rect.right) || !Number.isFinite(rect.bottom)) {
    return geometry;
  }

  return geometry.filter((item) => rectsIntersect(item.bounds, rect));
}
