/**
 * One-shot "pending target" store shared by the attachment focus and block
 * scroll requests. A request expires after a short TTL and notifies
 * subscribers, so whichever surface renders the matching content can consume
 * it without threading props through every pane.
 */

export type PendingTargetStore<T> = {
  request: (target: T) => void
  current: () => T | null
  clear: (matches?: (pending: T) => boolean) => void
  subscribe: (listener: (target: T | null) => void) => () => void
}

export function createPendingTargetStore<T>(ttlMs: number): PendingTargetStore<T> {
  let pending: T | null = null
  let expiryTimer: number | undefined
  const listeners = new Set<(target: T | null) => void>()

  const notify = (): void => {
    for (const listener of Array.from(listeners)) listener(pending)
  }

  return {
    request(target) {
      pending = target
      if (expiryTimer !== undefined) window.clearTimeout(expiryTimer)
      expiryTimer = window.setTimeout(() => {
        pending = null
        expiryTimer = undefined
        notify()
      }, ttlMs)
      notify()
    },
    current() {
      return pending
    },
    clear(matches) {
      if (matches !== undefined && (pending === null || !matches(pending))) return
      pending = null
      if (expiryTimer !== undefined) {
        window.clearTimeout(expiryTimer)
        expiryTimer = undefined
      }
      notify()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
