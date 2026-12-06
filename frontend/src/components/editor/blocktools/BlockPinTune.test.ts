import { describe, expect, it, vi } from 'vitest'

import { BlockPinTune, ensureBlockMetadata } from './BlockPinTune'

const NOW = new Date('2026-12-05T20:31:04.000Z')

describe('ensureBlockMetadata', () => {
  it('preserves an existing id and creation time', () => {
    expect(
      ensureBlockMetadata({ blockId: 'block-1', createdAt: '2026-01-02T03:04:05Z' }, () => NOW),
    ).toEqual({ blockId: 'block-1', createdAt: '2026-01-02T03:04:05Z' })
  })

  it('mints both values when the tune has no data yet', () => {
    const metadata = ensureBlockMetadata(undefined, () => NOW)
    expect(metadata.createdAt).toBe('2026-12-05T20:31:04.000Z')
    expect(metadata.blockId).not.toBe('')
  })

  it('replaces blank values instead of persisting them', () => {
    const metadata = ensureBlockMetadata({ blockId: '  ', createdAt: '' }, () => NOW)
    expect(metadata.blockId.trim()).not.toBe('')
    expect(metadata.createdAt).toBe('2026-12-05T20:31:04.000Z')
  })

  it('never reuses a minted id for a different block', () => {
    const first = ensureBlockMetadata(undefined, () => NOW)
    const second = ensureBlockMetadata(undefined, () => NOW)
    expect(first.blockId).not.toBe(second.blockId)
  })
})

describe('BlockPinTune', () => {
  it('saves its metadata and renders a Pin entry that flips to Unpin', async () => {
    let pinned = false
    const controller = {
      isPinned: vi.fn(() => pinned),
      toggle: vi.fn(async (_blockId: string, next: boolean) => {
        pinned = next
        return next
      }),
    }
    const tune = new BlockPinTune({
      config: { controller },
      data: { blockId: 'block-1', createdAt: '2026-01-01T00:00:00Z' },
    })

    expect(tune.save()).toEqual({ blockId: 'block-1', createdAt: '2026-01-01T00:00:00Z' })

    const element = tune.render()
    document.body.appendChild(element)
    const button = element
    expect(button.textContent).toBe('Pin')

    button.click()
    await vi.waitFor(() => expect(button.textContent).toBe('Unpin'))
    expect(controller.toggle).toHaveBeenCalledWith('block-1', true)

    button.click()
    await vi.waitFor(() => expect(button.textContent).toBe('Pin'))
    expect(controller.toggle).toHaveBeenCalledWith('block-1', false)
  })

  it('mints identity when the settings menu renders, not when the tune is constructed', () => {
    const metadataMinted = vi.fn()
    const controller = {
      isPinned: vi.fn(() => false),
      toggle: vi.fn(async () => false),
      metadataMinted,
    }
    const tune = new BlockPinTune({
      api: { blocks: { getCurrentBlockIndex: () => 2 } },
      config: { controller },
      data: undefined,
    })
    expect(metadataMinted).not.toHaveBeenCalled()

    const button = tune.render()
    expect(metadataMinted).toHaveBeenCalledTimes(1)
    expect(metadataMinted.mock.calls[0]?.[1]).toBe(2)
    expect(button.dataset.flowBlockId).toBe(metadataMinted.mock.calls[0]?.[0])
  })

  it('is inert without a controller', () => {
    const tune = new BlockPinTune({ data: { blockId: 'block-2', createdAt: '2026-01-01T00:00:00Z' } })
    const button = tune.render()
    button.click()
    expect(button.textContent).toBe('Pin')
  })
})
