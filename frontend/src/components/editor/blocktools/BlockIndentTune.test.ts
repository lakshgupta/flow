import { describe, expect, it, vi } from 'vitest'
import type { BlockAPI } from '@editorjs/editorjs'

import {
  applyBlockIndent,
  BlockIndentTune,
  MAX_BLOCK_INDENT,
  normalizeBlockIndent,
  resolveBlockIndentKey,
  stampBlockIndents,
} from './BlockIndentTune'

function blockHolder(name: string, withContentColumn = true): { block: BlockAPI; content: HTMLElement } {
  const holder = document.createElement('div')
  holder.className = 'ce-block'
  const content = withContentColumn ? document.createElement('div') : holder
  if (withContentColumn) {
    content.className = 'ce-block__content'
    holder.appendChild(content)
  }
  document.body.appendChild(holder)
  const block = {
    name,
    holder,
    dispatchChange: vi.fn(),
  } as unknown as BlockAPI
  return { block, content }
}

function menuTitles(tune: BlockIndentTune): string[] {
  const config = tune.render()
  const items = Array.isArray(config) ? config : [config]
  return items.map((item) => ('title' in item ? String(item.title ?? '') : ''))
}

describe('normalizeBlockIndent', () => {
  it('clamps, truncates and defaults unusable values', () => {
    expect(normalizeBlockIndent(undefined)).toBe(0)
    expect(normalizeBlockIndent('nope')).toBe(0)
    expect(normalizeBlockIndent(-3)).toBe(0)
    expect(normalizeBlockIndent(2.9)).toBe(2)
    expect(normalizeBlockIndent(99)).toBe(MAX_BLOCK_INDENT)
  })
})

describe('applyBlockIndent', () => {
  it('moves the content column and records the level', () => {
    const content = document.createElement('div')

    applyBlockIndent(content, 2)
    expect(content.style.getPropertyValue('--flow-block-indent')).toBe('calc(40px + 1.65rem)')
    expect(content.dataset.flowIndent).toBe('2')

    applyBlockIndent(content, 0)
    expect(content.style.getPropertyValue('--flow-block-indent')).toBe('')
    expect(content.dataset.flowIndent).toBe('0')
  })
})

/** One block whose content column holds `inner`, in its own editor holder. */
function blockWith(inner: string): { holder: HTMLElement; block: HTMLElement; target: HTMLElement } {
  const holder = document.createElement('div')
  holder.className = 'codex-editor'
  // Tab nests a block under the one above it, so the block under test needs a
  // neighbour above it in the holder.
  const above = document.createElement('div')
  above.className = 'ce-block'
  const aboveContent = document.createElement('div')
  aboveContent.className = 'ce-block__content'
  aboveContent.innerHTML = '<div class="ce-paragraph" contenteditable="true">above</div>'
  above.appendChild(aboveContent)
  holder.appendChild(above)
  const block = document.createElement('div')
  block.className = 'ce-block'
  const content = document.createElement('div')
  content.className = 'ce-block__content'
  content.innerHTML = inner
  block.appendChild(content)
  holder.appendChild(block)
  document.body.appendChild(holder)
  return { holder, block, target: content.firstElementChild as HTMLElement }
}

/** Dispatch a real keydown so `event.target` is the element the caret is in. */
function keyIntent(
  element: HTMLElement,
  holder: HTMLElement,
  init: KeyboardEventInit = {},
): ReturnType<typeof resolveBlockIndentKey> {
  let result: ReturnType<typeof resolveBlockIndentKey> = null
  const listener = (event: KeyboardEvent): void => {
    result = resolveBlockIndentKey(event, holder)
  }
  element.addEventListener('keydown', listener)
  element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, ...init }))
  element.removeEventListener('keydown', listener)
  return result
}

describe('resolveBlockIndentKey', () => {
  it('indents the block the caret is in, and outdents it with Shift', () => {
    const { holder, block, target } = blockWith('<div class="ce-paragraph" contenteditable="true"></div>')

    expect(keyIntent(target, holder)).toEqual({ block, content: block.firstElementChild, from: 0, to: 1 })

    applyBlockIndent(block.firstElementChild as HTMLElement, 2)
    expect(keyIntent(target, holder, { shiftKey: true })).toMatchObject({ from: 2, to: 1 })
  })

  it('indents every non-list block, including table cells and caption inputs', () => {
    const caption = blockWith('<textarea></textarea>')
    expect(keyIntent(caption.target, caption.holder)).toMatchObject({ to: 1 })

    const table = blockWith('<div class="tc-table"><div class="tc-cell" contenteditable="true"></div></div>')
    expect(keyIntent(table.target.firstElementChild as HTMLElement, table.holder)).toMatchObject({ to: 1 })

    const image = blockWith('<div class="image-tool"><input class="image-tool__caption" /></div>')
    expect(keyIntent(image.target.firstElementChild as HTMLElement, image.holder)).toMatchObject({ to: 1 })
  })

  it('leaves Tab to the code block textarea, which indents code instead', () => {
    const code = blockWith('<textarea class="flow-code-input"></textarea>')
    expect(keyIntent(code.target, code.holder)).toBeNull()
  })

  it('leaves Tab alone for list items, which nest through depth', () => {
    const list = blockWith('<div class="flow-list-item"><div class="flow-list-item-text"></div></div>')
    expect(keyIntent(list.target.firstElementChild as HTMLElement, list.holder)).toBeNull()
  })

  it('leaves Tab alone in editor chrome outside the block content column', () => {
    const { holder, block } = blockWith('<div class="ce-paragraph" contenteditable="true"></div>')
    const popover = document.createElement('div')
    popover.className = 'ce-popover'
    popover.innerHTML = '<button type="button">Move up</button>'
    block.appendChild(popover)

    expect(keyIntent(popover.firstElementChild as HTMLElement, holder)).toBeNull()
  })

  it('leaves Tab alone while the reference picker is open', () => {
    const { holder, target } = blockWith('<div class="ce-paragraph" contenteditable="true"></div>')
    const picker = document.createElement('div')
    picker.className = 'flow-reference-picker flow-reference-autocomplete'
    document.body.appendChild(picker)

    // The picker owns Tab while its suggestion list is up.
    expect(keyIntent(target, holder)).toBeNull()

    picker.hidden = true
    expect(keyIntent(target, holder)).toMatchObject({ from: 0, to: 1 })
    picker.remove()
  })

  it('ignores other keys, modifiers, and presses outside the editor', () => {
    const { holder, target } = blockWith('<div class="ce-paragraph" contenteditable="true"></div>')

    expect(keyIntent(target, holder, { key: 'Enter' })).toBeNull()
    expect(keyIntent(target, holder, { ctrlKey: true })).toBeNull()
    expect(keyIntent(target, holder, { altKey: true })).toBeNull()

    const outside = document.createElement('div')
    outside.className = 'ce-paragraph'
    document.body.appendChild(outside)
    expect(keyIntent(outside, holder)).toBeNull()
  })

  it('treats the Linux ISO_Left_Tab key as Shift+Tab', () => {
    const { holder, block, target } = blockWith('<div class="ce-paragraph" contenteditable="true"></div>')
    applyBlockIndent(block.firstElementChild as HTMLElement, 2)
    let result: ReturnType<typeof resolveBlockIndentKey> = null
    const listener = (event: KeyboardEvent): void => {
      result = resolveBlockIndentKey(event, holder)
    }
    target.addEventListener('keydown', listener)
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'ISO_Left_Tab', shiftKey: true, bubbles: true, cancelable: true }))
    target.removeEventListener('keydown', listener)
    expect(result).toMatchObject({ from: 2, to: 1 })
  })

  it('nests the block under the one above, not one step past its own level', () => {
    const { holder, block, target } = blockWith('<div class="image-tool"><img src="pic.png" /></div>')
    const content = block.firstElementChild as HTMLElement

    // The block above is flush, so the image becomes its child.
    expect(keyIntent(target, holder)).toMatchObject({ from: 0, to: 1 })

    // Once it is that child, Tab has nowhere to go.
    applyBlockIndent(content, 1)
    expect(keyIntent(target, holder)).toBeNull()
  })

  it('follows the level of the block above', () => {
    const { holder, target } = blockWith('<div class="image-tool"><img src="pic.png" /></div>')
    const above = holder.querySelectorAll<HTMLElement>('.ce-block')[0]

    applyBlockIndent(above.querySelector('.ce-block__content') as HTMLElement, 1)
    expect(keyIntent(target, holder)).toMatchObject({ from: 0, to: 2 })
  })

  it('does not indent past the level bounds', () => {
    const { holder, block, target } = blockWith('<div class="ce-paragraph" contenteditable="true"></div>')
    const content = block.firstElementChild as HTMLElement

    applyBlockIndent(content, MAX_BLOCK_INDENT)
    expect(keyIntent(target, holder)).toBeNull()

    applyBlockIndent(content, 0)
    expect(keyIntent(target, holder, { shiftKey: true })).toBeNull()
  })
})

describe('stampBlockIndents', () => {
  it('applies the level each stored block carries', () => {
    document.body.innerHTML = ''
    const first = blockHolder('table')
    const second = blockHolder('image')
    const third = blockHolder('paragraph')

    stampBlockIndents(document.body, [
      { type: 'table', data: {}, tunes: { flowIndent: { indent: 1 } } },
      { type: 'image', data: {}, tunes: { flowIndent: { indent: 3 } } },
      { type: 'paragraph', data: {} },
    ] as never)

    expect(first.content.style.getPropertyValue('--flow-block-indent')).toBe('calc(20px + 1.65rem)')
    expect(second.content.style.getPropertyValue('--flow-block-indent')).toBe('calc(60px + 1.65rem)')
    expect(third.content.style.getPropertyValue('--flow-block-indent')).toBe('')
  })
})

describe('BlockIndentTune', () => {
  it('saves and applies the level it was constructed with', () => {
    const { block, content } = blockHolder('table')
    const tune = new BlockIndentTune({ block, data: { indent: 2 } })

    expect(tune.save()).toEqual({ indent: 2 })
    expect(tune.wrap(content)).toBe(content)
    expect(content.style.getPropertyValue('--flow-block-indent')).toBe('calc(40px + 1.65rem)')
  })

  it('saves the level the rendered column carries, so a Tab change is kept', () => {
    const { block, content } = blockHolder('image')
    const tune = new BlockIndentTune({ block })
    tune.wrap(content)

    applyBlockIndent(content, 3)
    expect(tune.save()).toEqual({ indent: 3 })
  })

  it('offers Indent and Outdent for a non-list block', () => {
    const { block } = blockHolder('image')
    const tune = new BlockIndentTune({ block })

    expect(menuTitles(tune)).toEqual(['Indent', 'Outdent'])
  })

  it('offers no indent rows for a list item, which indents by depth', () => {
    const { block } = blockHolder('list-item')
    const tune = new BlockIndentTune({ block })

    expect(tune.render()).toEqual([])
  })

  it('indents and outdents through the menu rows, then asks for a save', () => {
    const { block, content } = blockHolder('mermaid')
    const tune = new BlockIndentTune({ block })
    tune.wrap(content)

    const [, outdent] = tune.render() as Array<{ onActivate?: () => void }>
    const [indent] = tune.render() as Array<{ onActivate?: () => void }>

    indent.onActivate?.()
    expect(content.style.getPropertyValue('--flow-block-indent')).toBe('calc(20px + 1.65rem)')
    expect(tune.save()).toEqual({ indent: 1 })

    indent.onActivate?.()
    expect(tune.save()).toEqual({ indent: 2 })

    outdent.onActivate?.()
    outdent.onActivate?.()
    expect(tune.save()).toEqual({ indent: 0 })
    expect(content.style.getPropertyValue('--flow-block-indent')).toBe('')
    expect((block.dispatchChange as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(4)
  })

  it('does not indent past the maximum or below zero', () => {
    const { block } = blockHolder('code')
    const tune = new BlockIndentTune({ block, data: { indent: MAX_BLOCK_INDENT } })

    const [indent] = tune.render() as Array<{ onActivate?: () => void }>
    indent.onActivate?.()
    expect(tune.save()).toEqual({ indent: MAX_BLOCK_INDENT })

    const flat = new BlockIndentTune({ block, data: { indent: 0 } })
    const [, outdent] = flat.render() as Array<{ onActivate?: () => void }>
    outdent.onActivate?.()
    expect(flat.save()).toEqual({ indent: 0 })
    expect((block.dispatchChange as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(0)
  })
})
