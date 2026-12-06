import { describe, expect, it, vi } from 'vitest'

import { NestedChecklist, type CheckItemData } from './NestedChecklist'

/** Build the tool with items and rendered DOM, ready for key events. */
function makeTool(items: CheckItemData[]) {
  const api = {
    blocks: {
      delete: vi.fn(),
      insert: vi.fn(),
      getCurrentBlockIndex: vi.fn(() => 0),
    },
    caret: { setToBlock: vi.fn() },
  }
  const tool = new NestedChecklist({ data: { items }, api: api as never, readOnly: false })
  const holder = tool.render()
  document.body.appendChild(holder)
  return { tool, holder, api }
}

function textDivs(holder: HTMLElement): HTMLDivElement[] {
  return Array.from(holder.querySelectorAll('.flow-checklist-item-text'))
}

/** Dispatch a Tab keydown on a text div. */
function pressTab(div: HTMLDivElement, shift = false): void {
  div.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true }))
}

describe('NestedChecklist tool', () => {
  it('renders nested items with increasing indentation', () => {
    const { holder } = makeTool([
      { text: 'top', checked: false, items: [{ text: 'child', checked: false, items: [] }] },
      { text: 'second', checked: false, items: [] },
    ])
    // The DOM is a flat row list; nesting is expressed via margin-left depth.
    const rows = Array.from(holder.querySelectorAll('.flow-checklist-item')) as HTMLDivElement[]
    expect(rows).toHaveLength(3)
    expect(rows[0].style.marginLeft).toBe('0px')
    expect(rows[1].style.marginLeft).toBe('20px')
    expect(rows[2].style.marginLeft).toBe('0px')
  })

  it('Tab indents the item under the previous sibling', () => {
    const { tool, holder } = makeTool([
      { text: 'first', checked: false, items: [] },
      { text: 'second', checked: false, items: [] },
    ])
    const divs = textDivs(holder)
    pressTab(divs[1])

    const saved = tool.save().items
    expect(saved).toHaveLength(1)
    expect(saved[0].text).toBe('first')
    expect(saved[0].items.map((i) => i.text)).toEqual(['second'])
  })

  it('Tab on the first item is a no-op', () => {
    const { tool, holder } = makeTool([
      { text: 'only', checked: false, items: [] },
      { text: 'other', checked: false, items: [] },
    ])
    const divs = textDivs(holder)
    pressTab(divs[0])
    expect(tool.save().items).toHaveLength(2)
  })

  it('Shift+Tab outdents a nested item to the grandparent list', () => {
    const { tool, holder } = makeTool([
      {
        text: 'parent',
        checked: false,
        items: [{ text: 'child', checked: false, items: [] }],
      },
    ])
    // The child's text div is the second one.
    const divs = textDivs(holder)
    pressTab(divs[1], true)

    const saved = tool.save().items
    expect(saved.map((i) => i.text)).toEqual(['parent', 'child'])
  })

  it('Enter inserts an empty sibling after the caret item', () => {
    const { tool, holder } = makeTool([
      { text: 'one', checked: false, items: [] },
    ])
    const div = textDivs(holder)[0]
    div.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    const saved = tool.save().items
    expect(saved.map((i) => i.text)).toEqual(['one', ''])
  })

  it('Enter on an empty item exits the list with a paragraph below', () => {
    const { tool, holder, api } = makeTool([
      { text: 'Task', checked: false, items: [] },
      { text: '', checked: false, items: [] },
    ])

    textDivs(holder)[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

    expect(tool.save().items.map((item) => item.text)).toEqual(['Task'])
    expect(api.blocks.insert).toHaveBeenCalledWith('paragraph', { text: '' }, undefined, 1, false)
    expect(api.caret.setToBlock).toHaveBeenCalledWith(1, 'start')
    expect(api.blocks.delete).not.toHaveBeenCalled()
  })

  it('Backspace on the only empty item replaces the block with a paragraph', () => {
    const { tool, holder, api } = makeTool([{ text: '', checked: false, items: [] }])

    textDivs(holder)[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))

    expect(api.blocks.insert).toHaveBeenCalledWith('paragraph', { text: '' }, undefined, 0, false)
    expect(api.blocks.delete).toHaveBeenCalledWith(1)
    expect(api.caret.setToBlock).toHaveBeenCalledWith(0, 'start')
    expect(tool.save().items).toEqual([])
  })

  it('exiting from a middle item splits the checklist under a paragraph', () => {
    const { tool, holder, api } = makeTool([
      { text: 'First', checked: false, items: [] },
      { text: '', checked: false, items: [] },
      { text: 'Third', checked: true, items: [] },
    ])

    textDivs(holder)[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

    expect(tool.save().items.map((item) => item.text)).toEqual(['First'])
    expect(api.blocks.insert).toHaveBeenNthCalledWith(1, 'paragraph', { text: '' }, undefined, 1, false)
    expect(api.blocks.insert).toHaveBeenNthCalledWith(2, 'checklist', {
      items: [{ text: 'Third', checked: true, items: [] }],
    }, undefined, 2, false)
    expect(api.caret.setToBlock).toHaveBeenCalledWith(1, 'start')
  })

  it('exiting from an empty nested item splits after its parent', () => {
    const { tool, holder, api } = makeTool([
      {
        text: 'Parent',
        checked: false,
        items: [
          { text: 'Kept', checked: false, items: [] },
          { text: '', checked: false, items: [] },
        ],
      },
      { text: 'After', checked: false, items: [] },
    ])

    // DOM order: parent, kept child, empty child, then the item after the parent.
    textDivs(holder)[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))

    expect(tool.save().items).toEqual([
      { text: 'Parent', checked: false, items: [{ text: 'Kept', checked: false, items: [] }] },
    ])
    expect(api.blocks.insert).toHaveBeenNthCalledWith(2, 'checklist', {
      items: [{ text: 'After', checked: false, items: [] }],
    }, undefined, 2, false)
  })

  it('handled keys do not bubble to the editor above the block', () => {
    const { holder } = makeTool([{ text: 'one', checked: false, items: [] }])
    const outerKeyDown = vi.fn()
    document.addEventListener('keydown', outerKeyDown)

    textDivs(holder)[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    textDivs(holder)[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))

    expect(outerKeyDown).not.toHaveBeenCalled()
    document.removeEventListener('keydown', outerKeyDown)
  })

  it('copies the incoming items instead of editing the shared tool data', () => {
    // Editor.js reuses the `/` menu command's data object for every insertion.
    const shared: CheckItemData[] = [
      { text: 'Task', checked: false, items: [{ text: 'Child', checked: true, items: [] }] },
    ]
    const tool = new NestedChecklist({ data: { items: shared }, api: {} as never, readOnly: false })
    const holder = tool.render()
    document.body.appendChild(holder)

    const div = textDivs(holder)[0]
    div.textContent = 'Renamed'
    div.dispatchEvent(new Event('input'))
    const checkbox = holder.querySelector('input[type="checkbox"]') as HTMLInputElement
    checkbox.checked = true
    checkbox.dispatchEvent(new Event('change'))

    expect(shared[0].text).toBe('Task')
    expect(shared[0].checked).toBe(false)
    expect(shared[0].items[0].checked).toBe(true)
    expect(tool.save().items[0].text).toBe('Renamed')
    expect(tool.save().items[0].checked).toBe(true)
  })

  it('save() returns its own copy of the item tree', () => {
    const { tool } = makeTool([
      { text: 'Task', checked: true, items: [{ text: 'Child', checked: false, items: [] }] },
    ])

    const saved = tool.save()
    saved.items[0].checked = false
    saved.items[0].items[0].text = 'Changed outside'

    expect(tool.save().items).toEqual([
      { text: 'Task', checked: true, items: [{ text: 'Child', checked: false, items: [] }] },
    ])
  })

  it('checkbox toggle updates the checked state in saved data', () => {
    const { tool, holder } = makeTool([
      { text: 'task', checked: false, items: [] },
    ])
    const checkbox = holder.querySelector('input[type="checkbox"]') as HTMLInputElement
    checkbox.checked = true
    checkbox.dispatchEvent(new Event('change'))
    expect(tool.save().items[0].checked).toBe(true)
  })
})
