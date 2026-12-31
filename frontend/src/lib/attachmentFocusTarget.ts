/**
 * A one-shot "reveal this attachment" request from the content tree or the
 * index. The editor consumes it after its document renders: for a PDF with a
 * highlight it opens the reader and moves to that highlight; for any other
 * attachment it scrolls to the block and selects it.
 */

import { createPendingTargetStore } from './pendingTargetStore'

export type AttachmentFocusTarget = {
  documentId: string
  url: string
  /** Occurrence among blocks that point at the same URL (0-based). */
  index: number
  /** When set, reveal this highlight inside the PDF reader. */
  highlightId?: string
}

const TARGET_TTL_MS = 10_000
const store = createPendingTargetStore<AttachmentFocusTarget>(TARGET_TTL_MS)

/** Ask the editor for `documentId` to reveal an attachment block. */
export function requestAttachmentFocus(target: AttachmentFocusTarget): void {
  store.request(target)
}

/** The request still waiting to be consumed, if any. */
export function currentAttachmentFocusTarget(): AttachmentFocusTarget | null {
  return store.current()
}

/** Drop the pending request, optionally only when it matches. */
export function clearAttachmentFocusTarget(documentId?: string, url?: string): void {
  if (documentId !== undefined && url !== undefined) {
    store.clear((pending) => pending.documentId === documentId && pending.url === url)
    return
  }
  store.clear()
}

/** Subscribe to request/clear events; returns an unsubscribe function. */
export function subscribeAttachmentFocusTarget(
  listener: (target: AttachmentFocusTarget | null) => void,
): () => void {
  return store.subscribe(listener)
}
