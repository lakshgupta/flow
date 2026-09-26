import { describe, expect, it, vi } from 'vitest'

import { NestedChecklist, type CheckItemData } from './NestedChecklist'

/** Build the tool with items and rendered DOM, ready for key events. */
function makeTool(items: CheckItemData[]) {
  const api = { blocks: { delete: vi.fn(), getCurrentBlockIndex: vi.fn(() => 0) } }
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
