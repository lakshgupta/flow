import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { PinnedSurface, groupPinnedBlocksByDay } from './PinnedSurface'
import type { PinnedBlock, PinnedPage } from '../types'

const loadPinnedPage = vi.fn<(offset: number, limit: number) => Promise<PinnedPage>>()
const unpinBlock = vi.fn<(documentId: string, blockId: string) => Promise<void>>()

vi.mock('../lib/api', () => ({
  loadPinnedPage: (...args: unknown[]) => loadPinnedPage(...(args as [number, number])),
  unpinBlock: (...args: unknown[]) => unpinBlock(...(args as [string, string])),
}))

function block(overrides: Partial<PinnedBlock> = {}): PinnedBlock {
  return {
    documentId: 'notes/a',
    documentTitle: 'Note A',
    documentPath: 'content/notes/a.md',
    graph: 'notes',
    blockId: 'block-1',
    blockType: 'paragraph',
    snippet: 'A pinned paragraph',
    blockCreatedAt: '2026-12-05T09:00:00Z',
    pinnedAt: '2026-12-05T10:00:00Z',
    ...overrides,
  }
}

function page(items: PinnedBlock[], total = items.length, offset = 0): PinnedPage {
  return { items, total, offset, limit: 20 }
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('groupPinnedBlocksByDay', () => {
  it('keeps order and starts a new group when the creation day changes', () => {
    const groups = groupPinnedBlocksByDay([
      block({ blockId: 'a', blockCreatedAt: '2026-12-05T09:00:00Z' }),
      block({ blockId: 'b', blockCreatedAt: '2026-12-05T18:00:00Z' }),
      block({ blockId: 'c', blockCreatedAt: '2026-12-04T09:00:00Z' }),
    ])

    expect(groups.map((group) => group.items.map((item) => item.blockId))).toEqual([
      ['a', 'b'],
      ['c'],
    ])
  })

  it('labels rows without a usable date instead of dropping them', () => {
    const groups = groupPinnedBlocksByDay([block({ blockCreatedAt: 'not-a-date' })])
    expect(groups).toHaveLength(1)
    expect(groups[0].label).toBe('Date unknown')
  })
})

describe('PinnedSurface', () => {
  it('lists rows, groups them by creation day and opens a block on click', async () => {
    loadPinnedPage.mockResolvedValue(
      page([
        block({ blockId: 'a', snippet: 'Newest paragraph' }),
        block({ blockId: 'b', snippet: 'Older paragraph', blockCreatedAt: '2026-12-04T09:00:00Z' }),
      ]),
    )
    const onOpenBlock = vi.fn()
    render(<PinnedSurface onOpenBlock={onOpenBlock} />)

    expect(await screen.findByText('Newest paragraph')).toBeTruthy()
    expect(screen.getByText('Older paragraph')).toBeTruthy()
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(2)

    fireEvent.click(screen.getByText('Newest paragraph'))
    expect(onOpenBlock).toHaveBeenCalledWith('notes/a', 'notes', 'a')
  })

  it('paginates and loads the next page', async () => {
    loadPinnedPage
      .mockResolvedValueOnce(page([block({ snippet: 'Page one row' })], 25, 0))
      .mockResolvedValueOnce(page([block({ snippet: 'Page two row' })], 25, 20))

    render(<PinnedSurface onOpenBlock={vi.fn()} />)
    expect(await screen.findByText('Page one row')).toBeTruthy()
    expect(screen.getByText('Page 1 of 2')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Next' }))

    expect(await screen.findByText('Page two row')).toBeTruthy()
    expect(loadPinnedPage).toHaveBeenLastCalledWith(20, 20)
    expect(screen.getByText('Page 2 of 2')).toBeTruthy()
  })

  it('unpins a row optimistically and removes it', async () => {
    loadPinnedPage.mockResolvedValue(page([block({ snippet: 'Pinned row' })]))
    unpinBlock.mockResolvedValue(undefined)

    render(<PinnedSurface onOpenBlock={vi.fn()} />)
    expect(await screen.findByText('Pinned row')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Unpin block from/ }))

    await waitFor(() => expect(screen.queryByText('Pinned row')).toBeNull())
    expect(unpinBlock).toHaveBeenCalledWith('notes/a', 'block-1')
    expect(screen.getByText('No pinned blocks yet.')).toBeTruthy()
  })

  it('restores the row when unpinning fails', async () => {
    loadPinnedPage.mockResolvedValue(page([block({ snippet: 'Stubborn row' })]))
    unpinBlock.mockRejectedValue(new Error('network down'))

    render(<PinnedSurface onOpenBlock={vi.fn()} />)
    expect(await screen.findByText('Stubborn row')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Unpin block from/ }))

    expect(await screen.findByText('network down')).toBeTruthy()
    expect(screen.getByText('Stubborn row')).toBeTruthy()
  })

  it('shows the empty state with pinning guidance', async () => {
    loadPinnedPage.mockResolvedValue(page([], 0))
    render(<PinnedSurface onOpenBlock={vi.fn()} />)
    expect(await screen.findByText('Pin a block to find it here later.')).toBeTruthy()
  })
})
