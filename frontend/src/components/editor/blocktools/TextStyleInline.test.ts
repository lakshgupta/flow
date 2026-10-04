import { afterEach, describe, expect, it, vi } from 'vitest'

import NestedList from '@editorjs/nested-list'
import type { API, BlockAPI } from '@editorjs/editorjs'

import { TextStyleInline, textStyleOf } from './TextStyleInline'

type FakeBlock = {
  id: string
  name: string
  tag?: string
  text?: string
  items?: unknown[]
}

/**
 * A BlockAPI stand-in: the tool reads `id`, `name`, the holder's tag, and the
 * block's own saved data (which it passes on as a conversion override).
 */
function blockApi(block: FakeBlock): BlockAPI {
  const holder = document.createElement('div')
  holder.innerHTML =
    block.tag === undefined
      ? '<div class="ce-paragraph">text</div>'
      : `<${block.tag} class="ce-header">text</${block.tag}>`
  const data: Record<string, unknown> = {}
  if (block.text !== undefined) data['text'] = block.text
  if (block.items !== undefined) data['items'] = block.items
  return {
    id: block.id,
    name: block.name,
    holder,
    save: async () => ({ id: block.id, tool: block.name, data, tunes: {} }),
  } as unknown as BlockAPI
}

/** Minimal stand-in for the Editor.js API surface the tool uses. */
function createApi(blocks: FakeBlock[], index = 0) {
  const convert = vi.fn(async () => blockApi(blocks[0] ?? { id: 'block-1', name: 'paragraph' }))
  const api = {
    styles: { inlineToolButton: 'ce-inline-tool', inlineToolButtonActive: 'ce-inline-tool--active' },
    blocks: {
      getCurrentBlockIndex: () => (index < 0 || index >= blocks.length ? -1 : index),
      getBlockByIndex: (at: number) => (at >= 0 && at < blocks.length ? blockApi(blocks[at]) : undefined),
      convert,
    },
  } as unknown as API
  return { api, convert }
}

function menu(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.flow-turn-into')
  if (element === null) throw new Error('the text-style menu is not open')
  return element
}

/**
 * Mount the rendered button the way the inline toolbar does — inside the item
 * element the popover wraps every inline tool in — and return both. The tool
 * hides that *item*, not the button, so an empty slot is not left in the row.
 */
function mount(tool: TextStyleInline): { button: HTMLButtonElement; item: HTMLElement } {
  const item = document.createElement('div')
  item.setAttribute('data-item-name', 'textStyle')
  const button = tool.render()
  item.appendChild(button)
  document.body.appendChild(item)
  return { button, item }
}

/** The button's visible label (the style glyph, without the menu caret). */
function labelOf(button: HTMLButtonElement): string {
  return button.querySelector('.flow-text-style-label')?.textContent ?? ''
}

function optionKeys(): string[] {
  return Array.from(menu().querySelectorAll<HTMLElement>('.flow-turn-into-option')).map(
    (option) => option.dataset.style ?? '',
  )
}

function currentKey(): string | undefined {
  return menu().querySelector<HTMLElement>('.flow-turn-into-option-current')?.dataset.style
}

function pick(key: string): void {
  const option = menu().querySelector<HTMLElement>(`.flow-turn-into-option[data-style="${key}"]`)
  if (option === null) throw new Error(`no menu option for ${key}`)
  option.click()
}

/** What the list tool itself would export for the same data. */
function listExport(items: unknown[]): string {
  const nestedList = NestedList as unknown as {
    conversionConfig: { export: (data: { items: unknown[] }) => string }
  }
  return nestedList.conversionConfig.export({ items })
}

afterEach(() => {
  document.body.innerHTML = ''
  window.getSelection()?.removeAllRanges()
})

describe('textStyleOf', () => {
  it('reads the block styles the control can convert', () => {
    expect(textStyleOf(blockApi({ id: 'b', name: 'paragraph' }))).toBe('paragraph')
    expect(textStyleOf(blockApi({ id: 'b', name: 'header', tag: 'h1' }))).toBe('h1')
    expect(textStyleOf(blockApi({ id: 'b', name: 'header', tag: 'h3' }))).toBe('h3')
    // List and quote are sources too: the menu converts away from them.
    expect(textStyleOf(blockApi({ id: 'b', name: 'nested-list' }))).toBe('list')
    expect(textStyleOf(blockApi({ id: 'b', name: 'quote' }))).toBe('quote')
  })

  it('reports a legacy deep heading, which has a label but no menu entry', () => {
    expect(textStyleOf(blockApi({ id: 'b', name: 'header', tag: 'h4' }))).toBe('h4')
    expect(textStyleOf(blockApi({ id: 'b', name: 'header', tag: 'h6' }))).toBe('h6')
  })

  it('reports no style for blocks that have none', () => {
    for (const name of ['code', 'checklist', 'table', 'image', 'excalidraw', 'rawMarkdown']) {
      expect(textStyleOf(blockApi({ id: 'b', name })), name).toBeNull()
    }
    expect(textStyleOf(null)).toBeNull()
  })
})

describe('TextStyleInline', () => {
  it('renders a toolbar button labelled with the current style, plus a menu caret', () => {
    const { api } = createApi([{ id: 'block-1', name: 'header', tag: 'h2' }])
    const tool = new TextStyleInline({ api })
    const { button, item } = mount(tool)
    expect(button.classList.contains('ce-inline-tool')).toBe(true)

    expect(tool.checkState()).toBe(true)
    expect(labelOf(button)).toBe('H2')
    // The caret is what says "this opens a menu" rather than acting at once.
    expect(button.querySelector('.flow-text-style-caret')?.textContent).toBe('▾')
    expect(button.classList.contains('ce-inline-tool--active')).toBe(true)
    expect(button.title).toBe('Text style')
    expect(button.getAttribute('aria-label')).toBe('Text style')
    expect(item.hidden).toBe(false)
  })

  it('labels paragraph, list and quote with their own glyph', () => {
    const cases: Array<[string, string]> = [
      ['paragraph', '¶'],
      ['nested-list', '•'],
      ['quote', '“'],
    ]
    for (const [name, label] of cases) {
      const { api } = createApi([{ id: 'block-1', name }])
      const tool = new TextStyleInline({ api })
      const { button, item } = mount(tool)
      // A styled block reads as active; plain body text does not.
      expect(tool.checkState(), name).toBe(name !== 'paragraph')
      expect(labelOf(button), name).toBe(label)
      expect(item.hidden, name).toBe(false)
    }
  })

  it('keeps the paragraph label unmarked, and hides itself where a block has no style', () => {
    const paragraph = createApi([{ id: 'block-1', name: 'paragraph' }])
    const paragraphTool = new TextStyleInline({ api: paragraph.api })
    const paragraphMount = mount(paragraphTool)

    expect(paragraphTool.checkState()).toBe(false)
    expect(labelOf(paragraphMount.button)).toBe('¶')
    expect(paragraphMount.button.classList.contains('ce-inline-tool--active')).toBe(false)
    expect(paragraphMount.item.hidden).toBe(false)

    for (const name of ['code', 'checklist', 'table']) {
      const staticApi = createApi([{ id: 'block-1', name }])
      const tool = new TextStyleInline({ api: staticApi.api })
      const { item } = mount(tool)
      expect(tool.checkState(), name).toBe(false)
      // Hidden outright: a dead ¶ in the middle of a live toolbar is the
      // confusing part, and a tooltip is not an explanation.
      expect(item.hidden, name).toBe(true)
    }

    // No block at all (unfocused or read-only) is the same state.
    const none = createApi([], -1)
    const noneTool = new TextStyleInline({ api: none.api })
    const noneMount = mount(noneTool)
    expect(noneTool.checkState()).toBe(false)
    expect(noneMount.item.hidden).toBe(true)

    // Back on a paragraph it comes back.
    expect(paragraphTool.checkState()).toBe(false)
    expect(paragraphMount.item.hidden).toBe(false)
  })

  it('opens one menu offering every style the editor can round-trip', () => {
    const { api } = createApi([{ id: 'block-1', name: 'paragraph' }])
    new TextStyleInline({ api }).surround()

    // The list and the quote are what Editor.js's own inline conversion offered
    // for a heading; they live here now, in the only block-style menu.
    expect(optionKeys()).toEqual(['paragraph', 'h1', 'h2', 'h3', 'list', 'quote'])
    // The menu names itself, so the control's job needs no tooltip.
    expect(menu().querySelector('.flow-turn-into-title')?.textContent).toBe('Text style')
    expect(menu().getAttribute('aria-label')).toBe('Text style')
    for (const key of optionKeys()) {
      const option = menu().querySelector<HTMLElement>(`.flow-turn-into-option[data-style="${key}"]`)
      expect(option?.title).toBeTruthy()
      expect(option?.getAttribute('aria-label')).toBe(option?.title)
    }
    // The paragraph option is what a paragraph already is.
    expect(menu().querySelectorAll('.flow-turn-into-option-current')).toHaveLength(1)
    expect(currentKey()).toBe('paragraph')
    expect(menu().parentElement).toBe(document.body)
  })

  it('marks the block the caret is in as the current style', () => {
    const cases: Array<[FakeBlock, string]> = [
      [{ id: 'block-1', name: 'header', tag: 'h3' }, 'h3'],
      [{ id: 'block-1', name: 'nested-list' }, 'list'],
      [{ id: 'block-1', name: 'quote' }, 'quote'],
    ]
    for (const [block, key] of cases) {
      const { api } = createApi([block])
      new TextStyleInline({ api }).surround()
      expect(currentKey(), key).toBe(key)
      expect(
        menu().querySelector(`.flow-turn-into-option[data-style="${key}"]`)?.getAttribute('aria-current'),
      ).toBe('true')
      document.querySelector('.flow-turn-into')?.remove()
    }
  })

  it('leaves a legacy h4 block with no current entry, since nothing produces h4', () => {
    const { api } = createApi([{ id: 'block-1', name: 'header', tag: 'h4' }])
    new TextStyleInline({ api }).surround()

    expect(menu().querySelector('.flow-turn-into-option-current')).toBeNull()
    expect(optionKeys()).toContain('h2')
  })

  it('converts the captured block to the picked level, carrying its text across', async () => {
    const { api, convert } = createApi([
      { id: 'block-7', name: 'paragraph', text: 'Turn <mark>this</mark> into a heading.' },
    ])
    new TextStyleInline({ api }).surround()
    pick('h2')

    // The saved text travels as an override because Editor.js's own conversion
    // sanitizes the exported string under a field-keyed config, which unwraps
    // the inline marks.
    await vi.waitFor(() => expect(convert).toHaveBeenCalledTimes(1))
    expect(convert).toHaveBeenCalledWith('block-7', 'header', {
      level: 2,
      text: 'Turn <mark>this</mark> into a heading.',
    })
    expect(document.querySelector('.flow-turn-into')).toBeNull()
  })

  it('turns a heading back into a paragraph', async () => {
    const { api, convert } = createApi([
      { id: 'block-7', name: 'header', tag: 'h2', text: 'Turn <mark>this</mark> into a heading.' },
    ])
    new TextStyleInline({ api }).surround()
    pick('paragraph')

    await vi.waitFor(() => expect(convert).toHaveBeenCalledTimes(1))
    // No `level` for a paragraph; the header's own level is dropped with its tool.
    expect(convert).toHaveBeenCalledWith('block-7', 'paragraph', {
      text: 'Turn <mark>this</mark> into a heading.',
    })
  })

  it('turns a paragraph into a list, in the field shape the list tool builds', async () => {
    const { api, convert } = createApi([
      { id: 'block-7', name: 'paragraph', text: 'Turn <mark>this</mark> into a list.' },
    ])
    new TextStyleInline({ api }).surround()
    pick('list')

    await vi.waitFor(() => expect(convert).toHaveBeenCalledTimes(1))
    // `items` is the list tool's data field, so the marks ride in the item's
    // `content` — a `text` override would be ignored by the tool's own import.
    expect(convert).toHaveBeenCalledWith('block-7', 'nested-list', {
      items: [{ content: 'Turn <mark>this</mark> into a list.', items: [] }],
    })
  })

  it('turns a paragraph into a quote', async () => {
    const { api, convert } = createApi([
      { id: 'block-7', name: 'paragraph', text: 'Turn <mark>this</mark> into a quote.' },
    ])
    new TextStyleInline({ api }).surround()
    pick('quote')

    await vi.waitFor(() => expect(convert).toHaveBeenCalledTimes(1))
    expect(convert).toHaveBeenCalledWith('block-7', 'quote', {
      text: 'Turn <mark>this</mark> into a quote.',
    })
  })

  it('reads a list the way the list tool exports it, so nothing is lost on the way out', async () => {
    const items = [
      { content: 'one <mark>a</mark>', items: [{ content: 'nested', items: [] }] },
      { content: 'two', items: [] },
    ]
    const { api, convert } = createApi([{ id: 'block-7', name: 'nested-list', items }])
    new TextStyleInline({ api }).surround()
    pick('paragraph')

    await vi.waitFor(() => expect(convert).toHaveBeenCalledTimes(1))
    // Same string the list tool's own `conversionConfig.export` produces, which
    // is exactly what Editor.js would have converted from.
    expect(convert).toHaveBeenCalledWith('block-7', 'paragraph', { text: listExport(items) })
    const [, , overrides] = convert.mock.calls[0] as unknown as [string, string, { text: string }]
    expect(overrides.text).toContain('<mark>a</mark>')
  })

  it('does nothing when the block already has the picked style', () => {
    const { api, convert } = createApi([{ id: 'block-7', name: 'header', tag: 'h1' }])
    new TextStyleInline({ api }).surround()
    pick('h1')

    expect(convert).not.toHaveBeenCalled()
    expect(document.querySelector('.flow-turn-into')).toBeNull()
  })

  it('opens nothing for a block it cannot convert', () => {
    for (const name of ['code', 'table', 'rawMarkdown', 'excalidraw']) {
      const { api, convert } = createApi([{ id: 'block-1', name }])
      new TextStyleInline({ api }).surround()
      expect(document.querySelector('.flow-turn-into'), name).toBeNull()
      expect(convert, name).not.toHaveBeenCalled()
    }
  })

  it('opens upwards when there is no room below the selection', () => {
    const { api } = createApi([{ id: 'block-1', name: 'paragraph' }])
    const tool = new TextStyleInline({ api })
    const { button } = mount(tool)

    // jsdom hands back zero-sized rects, so the menu's own box and the
    // selection's have to be stubbed for the flip to be observable.
    const menuHeight = 200
    const belowSelection = window.innerHeight - 40
    const rect = new DOMRect(100, belowSelection, 60, 20)
    const original = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
      if (this.classList.contains('flow-turn-into')) return new DOMRect(0, 0, 152, menuHeight)
      return rect
    }
    try {
      tool.surround()
    } finally {
      Element.prototype.getBoundingClientRect = original
    }

    const menu = document.querySelector<HTMLElement>('.flow-turn-into')
    const top = Number.parseInt(menu?.style.top ?? '', 10)
    // Above the selection, and fully on screen, instead of off the bottom edge.
    expect(top + menuHeight).toBeLessThanOrEqual(window.innerHeight)
    expect(top).toBeLessThan(belowSelection)
    button.remove()
  })

  it('dismisses the menu on Escape and on an outside pointer press', () => {
    const { api, convert } = createApi([{ id: 'block-1', name: 'paragraph' }])
    new TextStyleInline({ api }).surround()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(document.querySelector('.flow-turn-into')).toBeNull()

    new TextStyleInline({ api }).surround()
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(document.querySelector('.flow-turn-into')).toBeNull()
    expect(convert).not.toHaveBeenCalled()
  })

  it('declares itself inline and adds no markup of its own to sanitize', () => {
    expect(TextStyleInline.isInline).toBe(true)
    expect(TextStyleInline.title).toBe('Text style')
    expect((TextStyleInline as { sanitize?: unknown }).sanitize).toBeUndefined()
  })
})
