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
// Bound the session cache: old URLs fall out once the cap is reached.
const MAX_REMEMBERED_PDF_URLS = 128

/** The active zoom for an asset URL, or undefined when no reader has opened it. */
export function getPdfZoom(url: string): number | undefined {
  const zoom = zoomByUrl.get(url)
  if (zoom !== undefined) {
    zoomByUrl.delete(url)
    zoomByUrl.set(url, zoom)
  }
  return zoom
}

/** Publish a reader's zoom (0 = fit) for other surfaces viewing the same PDF. */
export function setPdfZoom(url: string, zoom: number): void {
  if (url === '') return
  const next = normalizePdfZoom(zoom)
  const previous = zoomByUrl.get(url)
  if (previous === next) return
  if (previous !== undefined) zoomByUrl.delete(url)
  zoomByUrl.set(url, next)
  if (zoomByUrl.size > MAX_REMEMBERED_PDF_URLS) {
    const oldest = zoomByUrl.keys().next().value
    if (oldest !== undefined) zoomByUrl.delete(oldest)
  }
}
