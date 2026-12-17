/**
 * Shared PDF zoom for the inline reader and the panel viewer.
 *
 * A PDF block stores its own `zoom` (0 = fit the column). The panel viewer is
 * opened by asset URL, so it reads the last active zoom for that URL instead of
 * always starting at fit width. This keeps the panel's percentage and page
 * size in step with the reader mode.
 */

import { normalizePdfZoom } from '../blockEditor/pdfAnnotations'

const zoomByUrl = new Map<string, number>()

/** The active zoom for an asset URL, or undefined when no reader has opened it. */
export function getPdfZoom(url: string): number | undefined {
  return zoomByUrl.get(url)
}

/** Publish a reader's zoom (0 = fit) for other surfaces viewing the same PDF. */
export function setPdfZoom(url: string, zoom: number): void {
  if (url === '') return
  const next = normalizePdfZoom(zoom)
  if (zoomByUrl.get(url) === next) return
  zoomByUrl.set(url, next)
}
