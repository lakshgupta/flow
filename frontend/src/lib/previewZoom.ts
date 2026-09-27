/**
 * Zoom and pan math for the Excalidraw preview dialog.
 *
 * The dialog applies a single `translate(x, y) scale(s)` transform with
 * `transform-origin: 0 0`; all of the arithmetic that decides that transform
 * lives here so it can be unit-tested without a DOM.
 */

export const PREVIEW_MIN_ZOOM = 0.1;
export const PREVIEW_MAX_ZOOM = 8;

export type PreviewTransform = { scale: number; x: number; y: number };
export type PreviewPoint = { x: number; y: number };
export type PreviewSize = { width: number; height: number };

/** Keep the zoom inside the range the dialog supports. */
export function clampPreviewZoom(scale: number): number {
  return Math.min(PREVIEW_MAX_ZOOM, Math.max(PREVIEW_MIN_ZOOM, scale));
}

/**
 * Scale by `factor` while keeping the content under `point` (viewport
 * coordinates) pinned to the same spot. At a zoom bound this is a no-op and
 * returns the input unchanged.
 */
export function zoomPreviewAroundPoint(
  state: PreviewTransform,
  factor: number,
  point: PreviewPoint,
): PreviewTransform {
  const scale = clampPreviewZoom(state.scale * factor);
  if (scale === state.scale) return state;
  const ratio = scale / state.scale;
  return {
    scale,
    x: point.x - (point.x - state.x) * ratio,
    y: point.y - (point.y - state.y) * ratio,
  };
}

/** Translate the stage by a viewport-space delta. */
export function panPreview(state: PreviewTransform, dx: number, dy: number): PreviewTransform {
  return { scale: state.scale, x: state.x + dx, y: state.y + dy };
}

/**
 * Scale the content to fit `viewport` (minus `padding`), never above 1:1, and
 * centre it. Zero or negative measurements fall back to the origin so callers
 * never divide by zero.
 */
export function fitPreviewTransform(
  natural: PreviewSize,
  viewport: PreviewSize,
  padding = 24,
): PreviewTransform {
  if (
    natural.width <= 0 ||
    natural.height <= 0 ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return { scale: 1, x: 0, y: 0 };
  }
  const available = {
    width: Math.max(1, viewport.width - padding * 2),
    height: Math.max(1, viewport.height - padding * 2),
  };
  const scale = clampPreviewZoom(
    Math.min(1, available.width / natural.width, available.height / natural.height),
  );
  return {
    scale,
    x: (viewport.width - natural.width * scale) / 2,
    y: (viewport.height - natural.height * scale) / 2,
  };
}
