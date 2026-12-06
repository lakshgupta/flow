import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  clearBlockScrollTarget,
  currentBlockScrollTarget,
  requestBlockScroll,
  subscribeBlockScrollTarget,
} from './blockScrollTarget'

afterEach(() => {
  clearBlockScrollTarget()
  vi.useRealTimers()
})

describe('blockScrollTarget', () => {
  it('holds one request and notifies subscribers', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeBlockScrollTarget(listener)

    requestBlockScroll('notes/a', 'block-1')

    expect(currentBlockScrollTarget()).toEqual({ documentId: 'notes/a', blockId: 'block-1' })
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('clears only a matching request', () => {
    requestBlockScroll('notes/a', 'block-1')

    clearBlockScrollTarget('notes/b', 'block-1')
    expect(currentBlockScrollTarget()).not.toBeNull()

    clearBlockScrollTarget('notes/a', 'block-1')
    expect(currentBlockScrollTarget()).toBeNull()
  })

  it('expires a request that nothing consumed', () => {
    vi.useFakeTimers()
    requestBlockScroll('notes/a', 'block-1')
    vi.advanceTimersByTime(10_001)
    expect(currentBlockScrollTarget()).toBeNull()
  })
})
