/**
 * A one-shot "reveal this block" request.
 *
 * The Pinned page asks the App to open a document, then the document's own
 * editor (which mounts and renders asynchronously) needs to scroll to the
 * block. Passing that through every pane in between would mean threading a
 * prop through Home, the thread stack and the right rail, so the request is
 * held here and consumed by whichever editor renders the matching document.
 */

import { createPendingTargetStore } from './pendingTargetStore'

export type BlockScrollTarget = {
  documentId: string
  blockId: string
}

const TARGET_TTL_MS = 10_000
const store = createPendingTargetStore<BlockScrollTarget>(TARGET_TTL_MS)

/** Ask the editor for `documentId` to reveal `blockId` once it has rendered. */
export function requestBlockScroll(documentId: string, blockId: string): void {
  store.request({ documentId, blockId })
}

/** The request still waiting to be consumed, if any. */
export function currentBlockScrollTarget(): BlockScrollTarget | null {
  return store.current()
}

/**
 * Drop the pending request. With an id pair, only drop it if it still matches,
 * so an unrelated newer request is not swallowed by a late scroll.
 */
export function clearBlockScrollTarget(documentId?: string, blockId?: string): void {
  if (documentId !== undefined && blockId !== undefined) {
    store.clear((pending) => pending.documentId === documentId && pending.blockId === blockId)
    return
  }
  store.clear()
}

/** Subscribe to request/clear events; returns an unsubscribe function. */
export function subscribeBlockScrollTarget(
  listener: (target: BlockScrollTarget | null) => void,
): () => void {
  return store.subscribe(listener)
}
