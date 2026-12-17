import { describe, expect, it, vi } from 'vitest'
import type { API, BlockAPI } from '@editorjs/editorjs'

import { ListItem, decorateListItems, insertListItemImage, normalizeListItem } from './ListItem'

describe('insertListItemImage', () => {
  it('puts the picture inside the item text and keeps a caret place after it', () => {
    const text = document.createElement('div')
    text.className = 'flow-list-item-text'
    text.contentEditable = 'true'
    text.textContent = '/image'
    document.body.appendChild(text)

    insertListItemImage(text, '/api/files?path=a.png', 'a.png')

    const image = text.querySelector('img')
    expect(image?.getAttribute('src')).toBe('/api/files?path=a.png')
    expect(image?.getAttribute('alt')).toBe('a.png')
    // The typed `/image` query is gone; only the picture and its caret remain.
    expect(text.textContent).toBe('')
    expect(text.lastElementChild?.tagName).toBe('BR')
    text.remove()
  })

  it('keeps the item text above the picture', () => {
    const text = document.createElement('div')
    text.className = 'flow-list-item-text'
    text.textContent = 'Note'
    document.body.appendChild(text)

    insertListItemImage(text, '/x.png')

    expect(text.firstChild?.nodeType).toBe(Node.TEXT_NODE)
    expect(text.textContent).toBe('Note')
    expect(text.querySelector('img')?.getAttribute('src')).toBe('/x.png')
    text.remove()
  })
})

function fakeBlock(id: string, item: HTMLElement): BlockAPI {
  const holder = document.createElement('div')
  holder.className = 'ce-block'
  const content = document.createElement('div')
  content.className = 'ce-block__content'
  content.appendChild(item)
  holder.appendChild(content)
  // In the document: a selection inside a detached node does not survive, and
  // the outliner keys read the real caret.
  document.body.appendChild(holder)
  return {
    id,
    holder,
    save: async () => ({ id, tool: 'list-item', data: {}, tunes: {} }),
    dispatchChange: vi.fn(),
  } as unknown as BlockAPI
}

/** A block that holds no list item (paragraph, image, table, …). */
function fakeContentBlock(id: string, indent = 0): BlockAPI {
  const holder = document.createElement('div')
  holder.className = 'ce-block'
  const content = document.createElement('div')
  content.className = 'ce-block__content'
  content.dataset.flowIndent = String(indent)
  holder.appendChild(content)
  return {
    id,
    holder,
    save: async () => ({ id, tool: 'image', data: {}, tunes: {} }),
    dispatchChange: vi.fn(),
  } as unknown as BlockAPI
}

function createApi(blocks: BlockAPI[], current: () => number, insert = vi.fn()) {
  const api = {
    blocks: {
      getCurrentBlockIndex: current,
      getBlocksCount: () => blocks.length,
      getBlockByIndex: (index: number) => blocks[index],
      insert,
      delete: vi.fn(),
      move: vi.fn(),
      convert: vi.fn(async () => fakeContentBlock('converted')),
    },
    caret: { setToBlock: vi.fn() },
  } as unknown as API
  return api
}

function caretAt(text: HTMLElement, offset: number): void {
  text.focus()
  const node = text.firstChild ?? text
  const range = document.createRange()
  range.setStart(node, offset)
  range.collapse(true)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function pressKey(target: HTMLElement, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

function selectEnd(element: HTMLElement): void {
  element.focus()
  const range = document.createRange()
  range.selectNodeContents(element)
  range.collapse(false)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function mount(data: ConstructorParameters<typeof ListItem>[0]['data'], api?: API) {
  const tool = new ListItem({ data, api: api ?? createApi([], () => 0) })
  const root = tool.render()
  const text = root.querySelector<HTMLElement>('.flow-list-item-text')
  if (text === null) throw new Error('missing item text')
  return { tool, root, text }
}

describe('normalizeListItem', () => {
  it('defaults to an empty top-level bullet', () => {
    expect(normalizeListItem(undefined)).toEqual({
      marker: 'bullet',
      depth: 0,
      content: '',
      checked: false,
      collapsed: false,
    })
  })

  it('clamps depth and unknown markers', () => {
    expect(normalizeListItem({ marker: 'nope' as never, depth: 42, content: 'x' })).toMatchObject({
      marker: 'bullet',
      depth: 8,
      content: 'x',
    })
  })
})

describe('ListItem', () => {
  it('allows line breaks in its content when Editor.js sanitizes the saved data', () => {
    // `style` on a picture carries the width a resize set, so it survives too.
    expect(ListItem.sanitize).toEqual({
      content: { br: true, img: { src: true, alt: true, style: true } },
    })
  })

  it('renders the marker, checkbox, chevron and editable text', () => {
    const { root, text } = mount({ marker: 'check', depth: 1, content: 'todo', checked: true })
    expect(root.dataset.marker).toBe('check')
    expect(root.dataset.depth).toBe('1')
    expect(text.innerHTML).toBe('todo')
    expect(root.querySelector('.flow-list-item-checkbox')?.hasAttribute('hidden')).toBe(false)
    expect(root.querySelector('.flow-list-item-chevron')?.hasAttribute('hidden')).toBe(true)

    const toggle = mount({ marker: 'toggle', depth: 0, content: 'later' }).root
    expect(toggle.querySelector<HTMLButtonElement>('.flow-list-item-chevron')?.textContent).toBe('▾')
  })

  it('saves the live DOM state for its marker', () => {
    const { tool, root, text } = mount({ marker: 'check', depth: 2, content: 'old', checked: false })
    text.innerHTML = 'new <b>text</b>'
    const checkbox = root.querySelector<HTMLInputElement>('.flow-list-item-checkbox')
    if (checkbox === null) throw new Error('missing checkbox')
    checkbox.checked = true
    expect(tool.save()).toEqual({ marker: 'check', depth: 2, content: 'new <b>text</b>', checked: true })
  })
})

describe('decorateListItems', () => {
  function item(marker: string, depth: number, content = ''): string {
    return `<div class="ce-block"><div class="ce-block__content"><div class="flow-list-item" data-marker="${marker}" data-depth="${depth}" data-collapsed="false">
      <span class="flow-list-item-marker"></span><button class="flow-list-item-chevron"></button><div class="flow-list-item-text">${content}</div>
    </div></div></div>`
  }

  it('numbers ordered items per depth and indents by depth', () => {
    document.body.innerHTML = item('ordered', 0) + item('ordered', 1) + item('ordered', 0)
    decorateListItems(document.body)
    const items = Array.from(document.body.querySelectorAll<HTMLElement>('.flow-list-item'))
    expect(items.map((entry) => entry.querySelector('.flow-list-item-marker')?.textContent)).toEqual(['1.', '1.', '2.'])
    expect(items[1].style.paddingLeft).toBe('20px')
  })

  it('keeps the list run through an indented block and hides it under a collapsed toggle', () => {
    const picture = '<div class="ce-block"><div class="ce-block__content" data-flow-indent="1"><div class="image-tool">pic</div></div></div>'
    document.body.innerHTML = item('ordered', 0) + picture + item('ordered', 0)
    decorateListItems(document.body)
    const markers = Array.from(document.body.querySelectorAll('.flow-list-item-marker')).map((entry) => entry.textContent)
    expect(markers).toEqual(['1.', '2.'])

    document.body.innerHTML = item('toggle', 0) + picture + item('bullet', 1)
    const items = Array.from(document.body.querySelectorAll<HTMLElement>('.flow-list-item'))
    items[0].dataset.collapsed = 'true'
    decorateListItems(document.body)
    const blocks = Array.from(document.body.querySelectorAll<HTMLElement>('.ce-block'))
    expect(blocks.map((block) => block.style.display)).toEqual(['', 'none', 'none'])
  })

  it('restarts ordered numbering after a non-list block', () => {
    document.body.innerHTML = item('ordered', 0) + item('ordered', 0) + '<div class="ce-block"><div class="ce-block__content"><div class="ce-paragraph">break</div></div></div>' + item('ordered', 0)
    decorateListItems(document.body)
    const markers = Array.from(document.body.querySelectorAll('.flow-list-item-marker')).map((entry) => entry.textContent)
    expect(markers).toEqual(['1.', '2.', '1.'])
  })

  it('hides descendants of a collapsed toggle until the next shallower block', () => {
    document.body.innerHTML = item('toggle', 0) + item('bullet', 1) + item('bullet', 2) + item('bullet', 0)
    const items = Array.from(document.body.querySelectorAll<HTMLElement>('.flow-list-item'))
    items[0].dataset.collapsed = 'true'
    decorateListItems(document.body)
    const blocks = Array.from(document.body.querySelectorAll<HTMLElement>('.ce-block'))
    expect(blocks.map((block) => block.style.display)).toEqual(['', 'none', 'none', ''])
    expect(items[0].querySelector('.flow-list-item-chevron')?.textContent).toBe('▸')
  })
})

describe('outliner keys', () => {
  it('splits at the caret and inserts the sibling after the subtree', async () => {
    const inserted = vi.fn(async () => fakeBlock('new', document.createElement('div')))
    const blocks: BlockAPI[] = []
    const api = createApi(blocks, () => 0, inserted)
    const tool = new ListItem({ data: { marker: 'bullet', depth: 0, content: 'alpha beta' }, api })
    const root = tool.render()
    document.body.appendChild(root)
    blocks.push(fakeBlock('current', root))
    const text = root.querySelector<HTMLElement>('.flow-list-item-text')
    if (text === null) throw new Error('missing item text')
    selectEnd(text)

    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    text.dispatchEvent(event)
    await vi.waitFor(() => expect(inserted).toHaveBeenCalledTimes(1))
    expect(event.defaultPrevented).toBe(true)
    const [type, data, , index] = inserted.mock.calls[0] as unknown as [string, Record<string, unknown>, unknown, number]
    expect(type).toBe('list-item')
    expect(data).toMatchObject({ marker: 'bullet', depth: 0 })
    expect(index).toBe(1)
  })

  it('moves the nested children with the text that continues on the next line', async () => {
    const inserted = vi.fn(async () => fakeBlock('new', document.createElement('div')))
    const blocks: BlockAPI[] = []
    const api = createApi(blocks, () => 0, inserted)
    const parent = new ListItem({ data: { marker: 'bullet', depth: 0, content: 'alpha beta' }, api })
    const child = new ListItem({ data: { marker: 'bullet', depth: 1, content: 'child' }, api })
    const parentRoot = parent.render()
    const childRoot = child.render()
    blocks.push(fakeBlock('a', parentRoot), fakeBlock('b', childRoot))

    const text = parentRoot.querySelector<HTMLElement>('.flow-list-item-text')
    if (text === null) throw new Error('missing item text')
    caretAt(text, 'alpha'.length)
    pressKey(text, { key: 'Enter' })

    await vi.waitFor(() => expect(inserted).toHaveBeenCalledTimes(1))
    // The sibling is created after the subtree, then moved in front of it so
    // the split-off text keeps the children.
    expect((inserted.mock.calls[0] as unknown as unknown[])[3]).toBe(2)
    expect(api.blocks.move).toHaveBeenCalledWith(1, 2)
  })

  it('keeps the nested children in place when Enter ends the line', async () => {
    const inserted = vi.fn(async () => fakeBlock('new', document.createElement('div')))
    const blocks: BlockAPI[] = []
    const api = createApi(blocks, () => 0, inserted)
    const parent = new ListItem({ data: { marker: 'bullet', depth: 0, content: 'alpha' }, api })
    const child = new ListItem({ data: { marker: 'bullet', depth: 1, content: 'child' }, api })
    const parentRoot = parent.render()
    const childRoot = child.render()
    blocks.push(fakeBlock('a', parentRoot), fakeBlock('b', childRoot))

    const text = parentRoot.querySelector<HTMLElement>('.flow-list-item-text')
    if (text === null) throw new Error('missing item text')
    selectEnd(text)
    pressKey(text, { key: 'Enter' })

    await vi.waitFor(() => expect(inserted).toHaveBeenCalledTimes(1))
    expect((inserted.mock.calls[0] as unknown as unknown[])[3]).toBe(2)
    expect(api.blocks.move).not.toHaveBeenCalled()
  })

  it('continues the list at the same depth on an empty item', async () => {
    const inserted = vi.fn(async () => fakeBlock('new', document.createElement('div')))
    const blocks: BlockAPI[] = []
    const api = createApi(blocks, () => 1, inserted)
    const item = new ListItem({ data: { marker: 'check', depth: 1, content: '', checked: true }, api })
    const root = item.render()
    blocks.push(fakeContentBlock('a', 1), fakeBlock('b', root))

    const text = root.querySelector<HTMLElement>('.flow-list-item-text')
    if (text === null) throw new Error('missing item text')
    caretAt(text, 0)
    pressKey(text, { key: 'Enter' })

    await vi.waitFor(() => expect(inserted).toHaveBeenCalledTimes(1))
    const [type, data, , index] = inserted.mock.calls[0] as unknown as [string, Record<string, unknown>, unknown, number]
    expect(type).toBe('list-item')
    expect(data).toMatchObject({ marker: 'check', depth: 1, checked: false })
    expect(index).toBe(2)
  })

  it('leaves the list on Shift+Tab at the top level, in place', async () => {
    const blocks: BlockAPI[] = []
    const api = createApi(blocks, () => 1)
    const item = new ListItem({ data: { marker: 'bullet', depth: 0, content: 'top' }, api })
    const root = item.render()
    blocks.push(fakeContentBlock('intro'), fakeBlock('b', root))

    const text = root.querySelector<HTMLElement>('.flow-list-item-text')
    if (text === null) throw new Error('missing item text')
    selectEnd(text)
    const event = pressKey(text, { key: 'Tab', shiftKey: true })

    // The line itself leaves the list: it becomes a paragraph where it stands.
    await vi.waitFor(() => expect(api.blocks.convert).toHaveBeenCalledWith('b', 'paragraph', { text: 'top' }))
    expect(event.defaultPrevented).toBe(true)
    expect(api.caret.setToBlock).toHaveBeenCalledWith(1, 'start')
    expect(api.caret.setToBlock).not.toHaveBeenCalledWith(0, 'end')
  })

  it('turns an empty top-level item into an empty paragraph, not a jump upward', async () => {
    const blocks: BlockAPI[] = []
    const api = createApi(blocks, () => 1)
    const item = new ListItem({ data: { marker: 'bullet', depth: 0, content: '' }, api })
    const root = item.render()
    blocks.push(fakeContentBlock('intro'), fakeBlock('b', root))

    const text = root.querySelector<HTMLElement>('.flow-list-item-text')
    if (text === null) throw new Error('missing item text')
    selectEnd(text)
    pressKey(text, { key: 'Tab', shiftKey: true })

    await vi.waitFor(() => expect(api.blocks.convert).toHaveBeenCalledWith('b', 'paragraph', { text: '' }))
    expect(api.caret.setToBlock).toHaveBeenCalledWith(1, 'start')
  })

  it('moves an indented image along with the item subtree', async () => {
    const blocks: BlockAPI[] = []
    const api = createApi(blocks, () => 1)
    const first = new ListItem({ data: { marker: 'bullet', depth: 0, content: 'parent' }, api })
    const second = new ListItem({ data: { marker: 'bullet', depth: 0, content: 'child' }, api })
    const firstRoot = first.render()
    const secondRoot = second.render()
    const picture = fakeContentBlock('img', 1)
    blocks.push(fakeBlock('a', firstRoot), fakeBlock('b', secondRoot), picture)

    const text = secondRoot.querySelector<HTMLElement>('.flow-list-item-text')
    if (text === null) throw new Error('missing item text')
    pressKey(text, { key: 'Tab' })

    await vi.waitFor(() => expect(secondRoot.dataset.depth).toBe('1'))
    const content = picture.holder.querySelector<HTMLElement>('.ce-block__content')
    expect(content?.dataset.flowIndent).toBe('2')
    expect(content?.style.getPropertyValue('--flow-block-indent')).toBe('calc(40px + 1.65rem)')
  })

  it('indents the item and its deeper followers together', async () => {
    const blocks: BlockAPI[] = []
    const api = createApi(blocks, () => 1)
    const first = new ListItem({ data: { marker: 'bullet', depth: 0, content: 'parent' }, api })
    const second = new ListItem({ data: { marker: 'bullet', depth: 0, content: 'child' }, api })
    const follower = new ListItem({ data: { marker: 'bullet', depth: 1, content: 'grandchild' }, api })
    const firstRoot = first.render()
    const secondRoot = second.render()
    const followerRoot = follower.render()
    blocks.push(fakeBlock('a', firstRoot), fakeBlock('b', secondRoot), fakeBlock('c', followerRoot))

    const text = secondRoot.querySelector<HTMLElement>('.flow-list-item-text')
    if (text === null) throw new Error('missing item text')
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    text.dispatchEvent(event)
    await vi.waitFor(() => expect(secondRoot.dataset.depth).toBe('1'))
    expect(followerRoot.dataset.depth).toBe('2')
    expect(firstRoot.dataset.depth).toBe('0')
  })

  it('outdents on Shift+Tab when the platform reports ISO_Left_Tab', async () => {
    const blocks: BlockAPI[] = []
    const api = createApi(blocks, () => 1)
    const first = new ListItem({ data: { marker: 'bullet', depth: 0, content: 'parent' }, api })
    const second = new ListItem({ data: { marker: 'bullet', depth: 1, content: 'child' }, api })
    const firstRoot = first.render()
    const secondRoot = second.render()
    blocks.push(fakeBlock('a', firstRoot), fakeBlock('b', secondRoot))

    const text = secondRoot.querySelector<HTMLElement>('.flow-list-item-text')
    if (text === null) throw new Error('missing item text')
    // Linux/X11 Chromium reports Shift+Tab as ISO_Left_Tab (keyCode 9, code Tab).
    const event = new KeyboardEvent('keydown', { key: 'ISO_Left_Tab', shiftKey: true, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'keyCode', { value: 9 })
    text.dispatchEvent(event)
    await vi.waitFor(() => expect(secondRoot.dataset.depth).toBe('0'))
    expect(event.defaultPrevented).toBe(true)
    expect(firstRoot.dataset.depth).toBe('0')
  })

  it('outdents the item and its deeper followers with Shift+Tab', async () => {
    const blocks: BlockAPI[] = []
    const api = createApi(blocks, () => 1)
    const first = new ListItem({ data: { marker: 'bullet', depth: 0, content: 'parent' }, api })
    const second = new ListItem({ data: { marker: 'check', depth: 1, content: 'child', checked: false }, api })
    const follower = new ListItem({ data: { marker: 'toggle', depth: 2, content: 'grandchild' }, api })
    const firstRoot = first.render()
    const secondRoot = second.render()
    const followerRoot = follower.render()
    blocks.push(fakeBlock('a', firstRoot), fakeBlock('b', secondRoot), fakeBlock('c', followerRoot))

    const text = secondRoot.querySelector<HTMLElement>('.flow-list-item-text')
    if (text === null) throw new Error('missing item text')
    const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    text.dispatchEvent(event)
    await vi.waitFor(() => expect(secondRoot.dataset.depth).toBe('0'))
    expect(followerRoot.dataset.depth).toBe('1')
    expect(firstRoot.dataset.depth).toBe('0')
    expect(event.defaultPrevented).toBe(true)
  })
})
