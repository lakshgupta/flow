/**
 * A one-shot "reveal this attachment" request from the content tree or the
 * index. The editor consumes it after its document renders: for a PDF with a
 * highlight it opens the reader and moves to that highlight; for any other
 * attachment it scrolls to the block and selects it.
 */

export type AttachmentFocusTarget = {
  documentId: string
  url: string
  /** Occurrence among blocks that point at the same URL (0-based). */
  index: number
  /** When set, reveal this highlight inside the PDF reader. */
  highlightId?: string
}

const TARGET_TTL_MS = 10_000

let pending: AttachmentFocusTarget | null = null
let expiryTimer: number | undefined
const listeners = new Set<(target: AttachmentFocusTarget | null) => void>()

function notify(): void {
  for (const listener of Array.from(listeners)) listener(pending)
}

/** Ask the editor for `documentId` to reveal an attachment block. */
export function requestAttachmentFocus(target: AttachmentFocusTarget): void {
  pending = target
  if (expiryTimer !== undefined) window.clearTimeout(expiryTimer)
  expiryTimer = window.setTimeout(() => {
    pending = null
    expiryTimer = undefined
    notify()
  }, TARGET_TTL_MS)
  notify()
}

/** The request still waiting to be consumed, if any. */
export function currentAttachmentFocusTarget(): AttachmentFocusTarget | null {
  return pending
}

/** Drop the pending request, optionally only when it matches. */
export function clearAttachmentFocusTarget(documentId?: string, url?: string): void {
  if (documentId !== undefined && url !== undefined) {
    if (pending === null || pending.documentId !== documentId || pending.url !== url) return
  }
  pending = null
  if (expiryTimer !== undefined) {
    window.clearTimeout(expiryTimer)
    expiryTimer = undefined
  }
  notify()
}

/** Subscribe to request/clear events; returns an unsubscribe function. */
export function subscribeAttachmentFocusTarget(
  listener: (target: AttachmentFocusTarget | null) => void,
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
