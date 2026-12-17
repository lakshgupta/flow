/**
 * Shared PDF highlights for the inline reader and the panel viewer.
 *
 * A PDF can be open in a document block and in the right-rail panel at the
 * same time. Both surfaces key their highlights by the asset URL here, so a
 * highlight made in one view appears in the other and survives a switch
 * between reader and panel. Block data remains the durable copy; the store
 * is the live session layer that keeps the two views in step.
 */

import { normalizePdfHighlights, type PdfHighlight } from '../blockEditor/pdfAnnotations'

const highlightsByUrl = new Map<string, PdfHighlight[]>()
const listenersByUrl = new Map<string, Set<(highlights: PdfHighlight[]) => void>>()

/** The stored highlights for an asset URL, or undefined when none are known yet. */
export function getPdfHighlights(url: string): PdfHighlight[] | undefined {
  return highlightsByUrl.get(url)
}

/** Replace the highlights for an asset URL and notify the other view. */
export function setPdfHighlights(url: string, highlights: PdfHighlight[]): void {
  if (url === '') return
  const next = normalizePdfHighlights(highlights)
  const previous = highlightsByUrl.get(url)
  if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(next)) return
  highlightsByUrl.set(url, next)
  for (const listener of Array.from(listenersByUrl.get(url) ?? [])) {
    listener(next)
  }
}

/** Subscribe to highlight changes for an asset URL. Returns an unsubscribe function. */
export function subscribePdfHighlights(
  url: string,
  listener: (highlights: PdfHighlight[]) => void,
): () => void {
  let listeners = listenersByUrl.get(url)
  if (listeners === undefined) {
    listeners = new Set()
    listenersByUrl.set(url, listeners)
  }
  listeners.add(listener)
  return () => {
    const current = listenersByUrl.get(url)
    if (current === undefined) return
    current.delete(listener)
    if (current.size === 0) listenersByUrl.delete(url)
  }
}
