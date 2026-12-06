import { describe, expect, it, vi } from 'vitest'

import { ToggleList, type ToggleItemData } from './ToggleList'

function makeTool(items: ToggleItemData[]) {
  const api = {
    blocks: {
      delete: vi.fn(),
      insert: vi.fn(),
      getCurrentBlockIndex: vi.fn(() => 0),
    },
    caret: { setToBlock: vi.fn() },
  }
  const tool = new ToggleList({ data: { items }, api: api as never, readOnly: false })
  const holder = tool.render()
  document.body.appendChild(holder)
  return { tool, holder, api }
}

function bodies(holder: HTMLElement): HTMLDivElement[] {
  return Array.from(holder.querySelectorAll<HTMLDivElement>('.flow-toggle-item-text'))
}

describe('ToggleList tool', () => {
  it('renders the label without its glyph and shows an open item\u2019s children', () => {
    const { holder } = makeTool([
      { content: '▾ Project', items: [{ content: '▸ Child', items: [] }] },
    ])

    expect(bodies(holder)[0].textContent).toBe('Project')
    const children = holder.querySelectorAll<HTMLElement>('.flow-toggle-children')
    expect(children[0].hidden).toBe(false)
    expect(children[0].querySelector('.flow-toggle-item-text')?.textContent).toBe('Child')
    expect(children[1].hidden).toBe(true)
  })

  it('copies the incoming items instead of editing the shared tool data', () => {
    // Editor.js reuses the `/` menu command's data object for every insertion.
    const shared: ToggleItemData[] = [{ content: '▾ Project', items: [] }]
    const api = { blocks: {}, caret: {} }
    const tool = new ToggleList({ data: { items: shared }, api: api as never, readOnly: false })
    const holder = tool.render()
    document.body.appendChild(holder)

    const body = bodies(holder)[0]
    body.textContent = 'Renamed'
    body.dispatchEvent(new Event('input'))

    expect(shared[0].content).toBe('▾ Project')
    expect(tool.save().items[0].content).toBe('▾ Renamed')
    tool.destroy()
  })

  it('editing one toggle leaves a duplicate built from its data unchanged', () => {
    const { tool: original, holder: originalHolder } = makeTool([
      { content: '▾ Project', items: [{ content: 'Child', items: [] }] },
    ])
    const snapshot = original.save()
    const duplicatedData = original.save()
    const duplicateApi = {
      blocks: { delete: vi.fn(), insert: vi.fn(), getCurrentBlockIndex: vi.fn(() => 1) },
      caret: { setToBlock: vi.fn() },
    }
    const duplicate = new ToggleList({
      data: duplicatedData,
      api: duplicateApi as never,
      readOnly: false,
    })
    document.body.appendChild(duplicate.render())

    const body = bodies(originalHolder)[0]
    body.textContent = 'Renamed'
    body.dispatchEvent(new Event('input'))
    originalHolder.querySelector<HTMLButtonElement>('.flow-toggle-chevron')?.click()

    expect(original.save().items).toEqual([
      { content: '▸ Renamed', items: [{ content: 'Child', items: [] }] },
    ])
    expect(duplicate.save()).toEqual(snapshot)
    expect(duplicatedData.items).toEqual(snapshot.items)

    duplicate.destroy()
    original.destroy()
  })

  it('save() returns its own copy of the item tree', () => {
    const { tool } = makeTool([{ content: '▾ Project', items: [{ content: 'Child', items: [] }] }])

    const saved = tool.save()
    saved.items[0].content = 'Mutated outside'
    saved.items.push({ content: '▾ Extra', items: [] })

    expect(tool.save().items).toEqual([
      { content: '▾ Project', items: [{ content: 'Child', items: [] }] },
    ])
  })

  it('Enter on an empty item exits the list with a paragraph below', () => {
    const { tool, holder, api } = makeTool([
      { content: '▾ Project', items: [] },
      { content: '▾', items: [] },
    ])

    bodies(holder)[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

    expect(tool.save().items.map((item) => item.content)).toEqual(['▾ Project'])
    expect(api.blocks.insert).toHaveBeenCalledWith('paragraph', { text: '' }, undefined, 1, false)
    expect(api.blocks.delete).not.toHaveBeenCalled()
    expect(api.caret.setToBlock).toHaveBeenCalledWith(1, 'start')
  })

  it('exiting from the last item replaces the empty block instead of leaving it', () => {
    const { tool, holder, api } = makeTool([{ content: '▾', items: [] }])

    const body = bodies(holder)[0]
    body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

    // Insert at the block's own index, then delete the now-shifted toggle block.
    expect(api.blocks.insert).toHaveBeenCalledWith('paragraph', { text: '' }, undefined, 0, false)
    expect(api.blocks.delete).toHaveBeenCalledWith(1)
    expect(api.caret.setToBlock).toHaveBeenCalledWith(0, 'start')
    expect(tool.save().items).toEqual([])
  })

  it('Backspace on an empty item exits the list the same way Enter does', () => {
    const { tool, holder, api } = makeTool([
      { content: '▾ Project', items: [] },
      { content: '▾', items: [] },
    ])

    bodies(holder)[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))

    expect(tool.save().items.map((item) => item.content)).toEqual(['▾ Project'])
    expect(api.blocks.insert).toHaveBeenCalledWith('paragraph', { text: '' }, undefined, 1, false)
    expect(api.caret.setToBlock).toHaveBeenCalledWith(1, 'start')
    expect(api.blocks.delete).not.toHaveBeenCalled()
  })

  it('Backspace on the only empty item replaces the block with a paragraph', () => {
    const { tool, holder, api } = makeTool([{ content: '▾', items: [] }])

    bodies(holder)[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))

    expect(api.blocks.insert).toHaveBeenCalledWith('paragraph', { text: '' }, undefined, 0, false)
    expect(api.blocks.delete).toHaveBeenCalledWith(1)
    expect(api.caret.setToBlock).toHaveBeenCalledWith(0, 'start')
    expect(tool.save().items).toEqual([])
  })

  it('Backspace on an empty item with children removes it without leaving the list', () => {
    const { tool, holder, api } = makeTool([
      { content: '▾', items: [{ content: 'Child', items: [] }] },
      { content: '▾ Second', items: [] },
    ])

    bodies(holder)[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))

    expect(api.blocks.insert).not.toHaveBeenCalled()
    expect(tool.save().items.map((item) => item.content)).toEqual(['▾ Second'])
  })

  it('leaving from a middle item splits the list under a paragraph', () => {
    const { tool, holder, api } = makeTool([
      { content: '▾ First', items: [] },
      { content: '▾', items: [] },
      { content: '▾ Third', items: [{ content: 'Child', items: [] }] },
    ])

    bodies(holder)[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

    // The block keeps the items above the empty one; the rest move to a new block.
    expect(tool.save().items.map((item) => item.content)).toEqual(['▾ First'])
    expect(api.blocks.insert).toHaveBeenNthCalledWith(1, 'paragraph', { text: '' }, undefined, 1, false)
    expect(api.blocks.insert).toHaveBeenNthCalledWith(2, 'toggle-list', {
      items: [{ content: '▾ Third', items: [{ content: 'Child', items: [] }] }],
    }, undefined, 2, false)
    expect(api.caret.setToBlock).toHaveBeenCalledWith(1, 'start')
    expect(api.blocks.delete).not.toHaveBeenCalled()
  })

  it('Backspace on a middle item splits the list too', () => {
    const { tool, holder, api } = makeTool([
      { content: '▾ First', items: [] },
      { content: '▾', items: [] },
      { content: '▾ Third', items: [] },
    ])

    bodies(holder)[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))

    expect(tool.save().items.map((item) => item.content)).toEqual(['▾ First'])
    expect(api.blocks.insert).toHaveBeenNthCalledWith(2, 'toggle-list', {
      items: [{ content: '▾ Third', items: [] }],
    }, undefined, 2, false)
  })

  it('leaving from an empty nested item splits after its parent', () => {
    const { tool, holder, api } = makeTool([
      {
        content: '▾ Parent',
        items: [
          { content: '▾ Kept child', items: [] },
          { content: '▾', items: [] },
        ],
      },
      { content: '▾ After', items: [] },
    ])

    // DOM order: parent, kept child, empty child, then the root item after it.
    bodies(holder)[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))

    // The parent keeps its remaining child; the root item after it moves below.
    expect(tool.save().items).toEqual([
      { content: '▾ Parent', items: [{ content: '▾ Kept child', items: [] }] },
    ])
    expect(api.blocks.insert).toHaveBeenNthCalledWith(1, 'paragraph', { text: '' }, undefined, 1, false)
    expect(api.blocks.insert).toHaveBeenNthCalledWith(2, 'toggle-list', {
      items: [{ content: '▾ After', items: [] }],
    }, undefined, 2, false)
    expect(api.caret.setToBlock).toHaveBeenCalledWith(1, 'start')
  })

  it('leaving from a nested item with no later root items just adds a paragraph', () => {
    const { tool, holder, api } = makeTool([
      { content: '▾ Parent', items: [{ content: '▾', items: [] }] },
    ])

    bodies(holder)[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

    expect(api.blocks.insert).toHaveBeenCalledTimes(1)
    expect(api.blocks.insert).toHaveBeenCalledWith('paragraph', { text: '' }, undefined, 1, false)
    expect(tool.save().items).toEqual([{ content: '▾ Parent', items: [] }])
  })

  it('Enter on an empty item that has children still adds a sibling', () => {
    const { tool, holder, api } = makeTool([
      { content: '▾', items: [{ content: 'Child', items: [] }] },
    ])

    bodies(holder)[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

    expect(api.blocks.insert).not.toHaveBeenCalled()
    expect(tool.save().items).toHaveLength(2)
  })

  it('clicking the label row toggles the item, not only the chevron', () => {
    const { tool, holder } = makeTool([
      { content: '▾ Project', items: [{ content: 'Child', items: [] }] },
    ])

    bodies(holder)[0].click()
    expect(tool.save().items[0].content).toBe('▸ Project')
    expect(holder.querySelector<HTMLElement>('.flow-toggle-children')?.hidden).toBe(true)

    // A second click on the row opens it again — one toggle per click.
    bodies(holder)[0].click()
    expect(tool.save().items[0].content).toBe('▾ Project')

    // The chevron still toggles exactly once (its click bubbles to the row).
    holder.querySelector<HTMLButtonElement>('.flow-toggle-chevron')?.click()
    expect(tool.save().items[0].content).toBe('▸ Project')
  })

  it('does not toggle when the click ends a text selection', () => {
    const { tool, holder } = makeTool([{ content: '▾ Project', items: [] }])
    const body = bodies(holder)[0]
    body.textContent = 'Selected text'
    const range = document.createRange()
    range.selectNodeContents(body)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)

    body.click()
    expect(tool.save().items[0].content).toBe('▾ Project')
    selection?.removeAllRanges()
  })

  it('collapsing an item hides its children and stores the closed glyph', () => {
    const { tool, holder } = makeTool([
      { content: '▾ Project', items: [{ content: 'Child', items: [] }] },
    ])

    holder.querySelector<HTMLButtonElement>('.flow-toggle-chevron')?.click()

    expect(tool.save().items[0].content).toBe('▸ Project')
    expect(holder.querySelector<HTMLElement>('.flow-toggle-children')?.hidden).toBe(true)
    expect(holder.querySelector('.flow-toggle-chevron')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('Enter inserts an empty sibling and Tab nests it under the previous item', () => {
    const { tool, holder } = makeTool([{ content: '▾ Project', items: [] }])

    // Editor.js listens above the block: the handled keys must not reach it, or
    // it adds a paragraph / moves focus on top of the list edit.
    const outerKeyDown = vi.fn()
    document.addEventListener('keydown', outerKeyDown)
    bodies(holder)[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(outerKeyDown).not.toHaveBeenCalled()
    document.removeEventListener('keydown', outerKeyDown)
    expect(tool.save().items).toHaveLength(2)

    bodies(holder)[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    const saved = tool.save().items
    expect(saved).toHaveLength(1)
    expect(saved[0].items.map((item) => item.content)).toEqual(['▾'])
  })

  it('shows a tooltip on hover and on keyboard focus, and hides it on leave/Escape', () => {
    const { tool, holder } = makeTool([{ content: '▾ Project', items: [] }])
    const chevron = holder.querySelector<HTMLButtonElement>('.flow-toggle-chevron')
    if (chevron === null) throw new Error('missing chevron')

    chevron.dispatchEvent(new Event('pointerenter'))
    expect(document.body.querySelector('.flow-toggle-tooltip')?.textContent).toBe('Collapse item')

    chevron.dispatchEvent(new Event('pointerleave'))
    expect(document.body.querySelector('.flow-toggle-tooltip')).toBeNull()

    chevron.dispatchEvent(new Event('focus'))
    expect(document.body.querySelector('.flow-toggle-tooltip')?.textContent).toBe('Collapse item')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(document.body.querySelector('.flow-toggle-tooltip')).toBeNull()

    tool.destroy()
  })

  it('keeps an open tooltip truthful when the chevron is clicked', () => {
    const { tool, holder } = makeTool([{ content: '▾ Project', items: [] }])
    const chevron = holder.querySelector<HTMLButtonElement>('.flow-toggle-chevron')
    if (chevron === null) throw new Error('missing chevron')

    chevron.dispatchEvent(new Event('pointerenter'))
    chevron.click()
    expect(document.body.querySelector('.flow-toggle-tooltip')?.textContent).toBe('Expand item')

    tool.destroy()
    expect(document.body.querySelector('.flow-toggle-tooltip')).toBeNull()
  })

  it('keeps the glyph while the label is edited', () => {
    const { tool, holder } = makeTool([{ content: '▸ Project', items: [] }])

    const body = bodies(holder)[0]
    body.innerHTML = 'Renamed'
    body.dispatchEvent(new Event('input', { bubbles: true }))

    expect(tool.save().items[0].content).toBe('▸ Renamed')
  })
})
