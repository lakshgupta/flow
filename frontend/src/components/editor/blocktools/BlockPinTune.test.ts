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
    const button = element.querySelector<HTMLButtonElement>('.flow-pin-tune-button')
    if (button === null) throw new Error('missing pin button')
    expect(button.textContent).toBe('Pin block')

    button.click()
    await vi.waitFor(() => expect(button.textContent).toBe('Unpin block'))
    expect(controller.toggle).toHaveBeenCalledWith('block-1', true)

    button.click()
    await vi.waitFor(() => expect(button.textContent).toBe('Pin block'))
    expect(controller.toggle).toHaveBeenCalledWith('block-1', false)
  })

  it('is inert without a controller', () => {
    const tune = new BlockPinTune({ data: { blockId: 'block-2', createdAt: '2026-01-01T00:00:00Z' } })
    const button = tune.render().querySelector<HTMLButtonElement>('.flow-pin-tune-button')
    if (button === null) throw new Error('missing pin button')
    button.click()
    expect(button.textContent).toBe('Pin block')
  })
})
