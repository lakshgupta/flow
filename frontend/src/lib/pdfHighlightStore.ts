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
// Bound the session cache: a long session can open many PDFs, and old URLs are
// safely dropped because block data remains the durable copy of the highlights.
const MAX_REMEMBERED_PDF_URLS = 128

function touch(url: string, highlights: PdfHighlight[]): void {
  highlightsByUrl.delete(url)
  highlightsByUrl.set(url, highlights)
}

function evictOldHighlights(): void {
  if (highlightsByUrl.size <= MAX_REMEMBERED_PDF_URLS) return
  for (const key of Array.from(highlightsByUrl.keys())) {
    if (highlightsByUrl.size <= MAX_REMEMBERED_PDF_URLS) return
    // Keep URLs with a live view subscribed: dropping them would lose the
    // session link between the inline reader and the panel until the next set.
    if ((listenersByUrl.get(key)?.size ?? 0) > 0) continue
    highlightsByUrl.delete(key)
  }
}

/** The stored highlights for an asset URL, or undefined when none are known yet. */
export function getPdfHighlights(url: string): PdfHighlight[] | undefined {
  const highlights = highlightsByUrl.get(url)
  if (highlights !== undefined) touch(url, highlights)
  return highlights
}

/** Replace the highlights for an asset URL and notify the other view. */
export function setPdfHighlights(url: string, highlights: PdfHighlight[]): void {
  if (url === '') return
  const next = normalizePdfHighlights(highlights)
  const previous = highlightsByUrl.get(url)
  if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(next)) {
    touch(url, previous)
    return
  }
  touch(url, next)
  evictOldHighlights()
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
