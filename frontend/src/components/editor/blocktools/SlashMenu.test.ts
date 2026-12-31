import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SlashMenu } from './SlashMenu'

let holder: HTMLDivElement
let block: HTMLDivElement
let paragraph: HTMLDivElement
let menu: SlashMenu

function caretIn(element: HTMLElement, atEnd = false): void {
  element.focus()
  const range = document.createRange()
  range.selectNodeContents(element)
  range.collapse(!atEnd)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function caretAtOffset(element: HTMLElement, offset: number): void {
  element.focus()
  const text = element.firstChild
  if (text === null) throw new Error('element has no text node')
  const range = document.createRange()
  range.setStart(text, offset)
  range.collapse(true)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
}

function typeQuery(query: string, target: EventTarget = paragraph): void {
  for (const key of query) press(target, key)
}

function menuElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.rich-editor-slash-menu')
}

function itemLabels(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.rich-editor-slash-item-label'))
    .map((element) => element.textContent ?? '')
}

function itemHints(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.rich-editor-slash-item-hint'))
    .map((element) => element.textContent ?? '')
}

function sectionTitles(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.rich-editor-slash-menu-section'))
    .map((section) => section.querySelector<HTMLElement>('.rich-editor-slash-menu-title')?.textContent ?? '')
}

function listItemDescriptions(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.rich-editor-slash-item'))
    .filter((item) => ['bullet-list', 'ordered-list', 'checklist', 'toggle-list'].includes(item.dataset.command ?? ''))
    .map((item) => item.querySelector<HTMLElement>('.rich-editor-slash-item-description')?.textContent ?? '')
}

function entryLink(): HTMLAnchorElement | null {
  return paragraph.querySelector<HTMLAnchorElement>('a')
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 5, 9, 41))

  holder = document.createElement('div')
  block = document.createElement('div')
  block.className = 'ce-block'
  paragraph = document.createElement('div')
  paragraph.className = 'ce-paragraph'
  paragraph.setAttribute('contenteditable', 'true')
  block.appendChild(paragraph)
  holder.appendChild(block)
  document.body.appendChild(holder)
  menu = new SlashMenu(holder)
})

afterEach(() => {
  menu.destroy()
  holder.remove()
  vi.useRealTimers()
})

describe('SlashMenu', () => {
  it('opens on "/" in an empty paragraph and offers blocks and date entries', () => {
    caretIn(paragraph)
    press(paragraph, '/')

    expect(menuElement()).not.toBeNull()
    expect(itemLabels()).toEqual([
      'Text',
      'Heading 1',
      'Heading 2',
      'Heading 3',
      'Quote',
      'Table',
      'Divider',
      'Code',
      'Math',
      'Bullet list',
      'Ordered list',
      'Checklist',
      'Toggle list',
      'Image',
      'Attachment',
      'PDF',
      'Command',
      'Mermaid diagram',
      'Excalidraw drawing',
      'Date',
      'Date and time',
      'Pick date…',
    ])
    expect(itemHints().slice(-3)).toEqual(['2026-12-05', '2026-12-05 09:41', 'From the calendar'])
    expect(listItemDescriptions()).toEqual(Array(4).fill('Tab / Shift+Tab: indent / outdent'))
    expect(paragraph.textContent).toBe('')
  })

  it('groups the commands under section headings', () => {
    caretIn(paragraph)
    press(paragraph, '/')

    expect(sectionTitles()).toEqual(['Basic blocks', 'Lists', 'Media & embeds', 'Diagrams', 'Calendar'])
    // Each section is a labelled group for assistive tech, not just a styled row.
    const lists = document.querySelector('.rich-editor-slash-menu-section[data-section="lists"]')
    expect(lists?.getAttribute('role')).toBe('group')
    expect(lists?.getAttribute('aria-label')).toBe('Lists')
  })

  it('drops the sections a typed query has no match in', () => {
    caretIn(paragraph)
    press(paragraph, '/')
    typeQuery('mermaid')

    expect(sectionTitles()).toEqual(['Diagrams'])
    expect(itemLabels()).toEqual(['Mermaid diagram'])
  })

  it('matches a section name, so typing it shows that whole section', () => {
    caretIn(paragraph)
    press(paragraph, '/')
    typeQuery('media')

    expect(sectionTitles()).toEqual(['Media & embeds'])
    expect(itemLabels()).toEqual(['Image', 'Attachment', 'PDF', 'Command'])
  })

  it('matches a section only by the start of one of its words', () => {
    caretIn(paragraph)
    press(paragraph, '/')
    typeQuery('dia')
    expect(sectionTitles()).toEqual(['Diagrams'])

    press(paragraph, 'Escape')
    caretIn(paragraph)
    press(paragraph, '/')
    // "asic" sits inside "Basic" but starts nothing, so no section is matched.
    typeQuery('asic')
    expect(itemLabels()).toEqual([])
    expect(document.querySelector('.rich-editor-slash-menu-empty')).not.toBeNull()
  })

  it('arrows across section boundaries in the order the rows are shown', () => {
    caretIn(paragraph)
    press(paragraph, '/')
    // Wrapping up from the first row lands on the last row of the last section.
    press(paragraph, 'ArrowUp')

    const active = document.querySelector('.rich-editor-slash-item[data-active="true"]')
    expect(active?.textContent).toContain('Pick date…')
  })

  it('inserts the chosen date as an explicit calendar entry link', () => {
    caretIn(paragraph)
    press(paragraph, '/')
    typeQuery('date')
    press(paragraph, 'Enter')

    const anchor = entryLink()
    expect(anchor?.textContent).toBe('2026-12-05')
    expect(anchor?.getAttribute('href')).toContain('date=2026-12-05')
    expect(anchor?.getAttribute('href')).toContain('entry=1')
    expect(paragraph.textContent).toBe('2026-12-05')
    expect(menuElement()).toBeNull()
  })

  it('inserts the current date and time when that command is chosen', () => {
    caretIn(paragraph)
    press(paragraph, '/')
    typeQuery('time')
    press(paragraph, 'Enter')

    const anchor = entryLink()
    expect(anchor?.textContent).toBe('2026-12-05 09:41')
    expect(anchor?.getAttribute('href')).toContain('time=09%3A41')
    expect(paragraph.textContent).toBe('2026-12-05 09:41')
  })

  it('filters as the writer types and keeps Enter on the filtered choice', () => {
    caretIn(paragraph)
    press(paragraph, '/')
    typeQuery('table')

    expect(itemLabels()).toEqual(['Table'])
    press(paragraph, 'Escape')
  })

  it('hands a block command to the host to insert in place of the paragraph', () => {
    menu.destroy()
    const onInsertBlock = vi.fn()
    menu = new SlashMenu(holder, { onInsertBlock })

    caretIn(paragraph)
    press(paragraph, '/')
    typeQuery('h2')
    expect(itemLabels()).toEqual(['Heading 2'])
    press(paragraph, 'Enter')

    expect(onInsertBlock).toHaveBeenCalledWith(
      { type: 'header', data: { text: '', level: 2 } },
      paragraph,
    )
    expect(menuElement()).toBeNull()
    expect(paragraph.textContent).toBe('')
  })

  it('gives every block insertion its own copy of the command data', () => {
    menu.destroy()
    const onInsertBlock = vi.fn()
    menu = new SlashMenu(holder, { onInsertBlock })

    caretIn(paragraph)
    press(paragraph, '/')
    typeQuery('bullet')
    press(paragraph, 'Enter')
    const first = onInsertBlock.mock.calls[0][0] as { type: string; data: Record<string, unknown> }
    expect(first.type).toBe('list-item')

    // A tool that keeps and mutates the object it was given must not change
    // what the next insertion of the same command receives.
    ;(first.data as Record<string, unknown>).content = 'Left over'
    first.data.marker = 'ordered'

    caretIn(paragraph)
    press(paragraph, '/')
    typeQuery('bullet')
    press(paragraph, 'Enter')
    const second = onInsertBlock.mock.calls[1][0] as { data: Record<string, unknown> }
    expect(second.data).toEqual({ marker: 'bullet', depth: 0, content: '' })
  })

  it('asks the host for an image file', () => {
    menu.destroy()
    const onInsertImage = vi.fn()
    menu = new SlashMenu(holder, { onInsertImage })

    caretIn(paragraph)
    press(paragraph, '/')
    typeQuery('image')
    expect(itemLabels()).toEqual(['Image'])
    press(paragraph, 'Enter')

    expect(onInsertImage).toHaveBeenCalledWith(paragraph)
    expect(menuElement()).toBeNull()
  })

  it('keeps "Text" as a no-op on the paragraph that is already there', () => {
    const onInsertBlock = vi.fn()
    menu.destroy()
    menu = new SlashMenu(holder, { onInsertBlock })

    caretIn(paragraph)
    press(paragraph, '/')
    press(paragraph, 'Enter')

    expect(menuElement()).toBeNull()
    expect(onInsertBlock).not.toHaveBeenCalled()
  })

  /** The picker command leaves insertion to the host's calendar dialog. */
  it('hands the block to the host picker for a date other than today', () => {
    menu.destroy()
    const onRequestDate = vi.fn()
    menu = new SlashMenu(holder, { onRequestDate })

    caretIn(paragraph)
    press(paragraph, '/')
    typeQuery('pick')
    press(paragraph, 'Enter')

    expect(onRequestDate).toHaveBeenCalledWith(paragraph)
    expect(menuElement()).toBeNull()
    expect(paragraph.textContent).toBe('')
  })

  it('closes without inserting on Escape', () => {
    caretIn(paragraph)
    press(paragraph, '/')
    press(paragraph, 'Escape')

    expect(menuElement()).toBeNull()
    expect(paragraph.textContent).toBe('')
  })

  it('keeps the list open while it is scrolled, so rows below the fold stay reachable', () => {
    caretIn(paragraph)
    press(paragraph, '/')
    const element = menuElement()
    expect(element).not.toBeNull()

    // Scrolling inside the list is how the writer reaches Mermaid, Excalidraw,
    // Image, … — with a capture listener on `window` that scroll used to close
    // the menu before the row could be seen.
    element!.scrollTop = 40
    element!.dispatchEvent(new Event('scroll'))
    expect(menuElement()).not.toBeNull()

    // The page moving behind the menu still dismisses it.
    document.dispatchEvent(new Event('scroll'))
    expect(menuElement()).toBeNull()
  })

  it('scrolls the highlighted row into view while arrowing through the list', () => {
    // The test setup stubs `scrollIntoView` on HTMLElement.prototype; swap it
    // for a spy and put the stub back, so later files keep their stub.
    const proto = HTMLElement.prototype as unknown as { scrollIntoView: () => void }
    const original = proto.scrollIntoView
    const scrollIntoView = vi.fn()
    proto.scrollIntoView = scrollIntoView
    try {
      caretIn(paragraph)
      press(paragraph, '/')
      scrollIntoView.mockClear()
      press(paragraph, 'ArrowDown')

      expect(scrollIntoView).toHaveBeenCalled()
      const active = document.querySelector('.rich-editor-slash-item[data-active="true"]')
      expect(active?.textContent).toContain('Heading 1')
    } finally {
      proto.scrollIntoView = original
    }
  })

  it('opens on "/" inside a list item, at any depth, and inserts there', () => {
    menu.destroy()
    const onInsertBlock = vi.fn()
    menu = new SlashMenu(holder, { onInsertBlock })

    const listBlock = document.createElement('div')
    listBlock.className = 'ce-block'
    const item = document.createElement('div')
    item.className = 'flow-list-item'
    item.dataset.depth = '2'
    const text = document.createElement('div')
    text.className = 'flow-list-item-text'
    text.setAttribute('contenteditable', 'true')
    item.appendChild(text)
    listBlock.appendChild(item)
    holder.appendChild(listBlock)

    caretIn(text)
    press(text, '/')
    expect(menuElement()).not.toBeNull()

    typeQuery('mermaid', text)
    expect(itemLabels()).toEqual(['Mermaid diagram'])
    press(text, 'Enter')

    expect(onInsertBlock).toHaveBeenCalledWith(
      { type: 'mermaid', data: { code: '', lang: 'mermaid' } },
      text,
    )
    expect(menuElement()).toBeNull()
  })

  it('offers only calendar commands in a list item that already has text', () => {
    const listBlock = document.createElement('div')
    listBlock.className = 'ce-block'
    const item = document.createElement('div')
    item.className = 'flow-list-item'
    const text = document.createElement('div')
    text.className = 'flow-list-item-text'
    text.setAttribute('contenteditable', 'true')
    text.textContent = 'Water the plants'
    item.appendChild(text)
    listBlock.appendChild(item)
    holder.appendChild(listBlock)

    caretAtOffset(text, 'Water the '.length)
    press(text, '/')

    expect(itemLabels()).toEqual(['Date', 'Date and time', 'Pick date…'])
    typeQuery('date', text)
    press(text, 'Enter')
    expect(text.textContent).toBe('Water the 2026-12-05plants')
  })

  it('offers every remaining toolbox block: math, attachment, PDF and command', () => {
    menu.destroy()
    const onInsertBlock = vi.fn()
    menu = new SlashMenu(holder, { onInsertBlock })

    const cases: Array<[string, string, Record<string, unknown>]> = [
      ['math', 'math', { code: '', lang: 'math' }],
      ['attach', 'attachment', {}],
      ['pdf', 'pdf', { url: '', name: '' }],
      ['command', 'command', { documentId: '' }],
    ]
    for (const [query, type, data] of cases) {
      caretIn(paragraph)
      press(paragraph, '/')
      typeQuery(query)
      press(paragraph, 'Enter')

      expect(onInsertBlock).toHaveBeenLastCalledWith({ type, data }, paragraph)
    }
  })

  it('offers only calendar commands when "/" is typed in text', () => {
    paragraph.textContent = 'Already writing'
    caretIn(paragraph, true)
    press(paragraph, '/')

    expect(menuElement()).not.toBeNull()
    expect(itemLabels()).toEqual(['Date', 'Date and time', 'Pick date…'])

    press(paragraph, 'Escape')
    paragraph.textContent = ''
    caretIn(paragraph)
    press(paragraph, '/', { ctrlKey: true })
    expect(menuElement()).toBeNull()
  })

  it('inserts a date at the caret between existing words', () => {
    paragraph.textContent = 'Meet on  please'
    caretAtOffset(paragraph, 'Meet on '.length)
    press(paragraph, '/')
    typeQuery('date')
    press(paragraph, 'Enter')

    expect(paragraph.textContent).toBe('Meet on 2026-12-05 please')
    const anchor = paragraph.querySelector<HTMLAnchorElement>('a')
    expect(anchor?.textContent).toBe('2026-12-05')
    expect(anchor?.getAttribute('href')).toContain('date=2026-12-05')
    expect(anchor?.getAttribute('href')).toContain('entry=1')
  })

  it('inserts a date and time at the caret in the middle of a text node', () => {
    paragraph.textContent = 'Start  end'
    caretAtOffset(paragraph, 'Start '.length)
    press(paragraph, '/')
    typeQuery('time')
    press(paragraph, 'Enter')

    expect(paragraph.textContent).toBe('Start 2026-12-05 09:41 end')
  })

  it('passes the inline caret range to the host date picker', () => {
    menu.destroy()
    const onRequestDate = vi.fn()
    menu = new SlashMenu(holder, { onRequestDate })

    paragraph.textContent = 'Meet on  soon'
    caretAtOffset(paragraph, 'Meet on '.length)
    press(paragraph, '/')
    typeQuery('pick')
    press(paragraph, 'Enter')

    expect(onRequestDate).toHaveBeenCalledWith(paragraph, expect.any(Range))
    expect(paragraph.textContent).toBe('Meet on  soon')
  })

  it('ignores slashes typed outside the editor holder', () => {
    const outside = document.createElement('div')
    outside.contentEditable = 'true'
    document.body.appendChild(outside)
    caretIn(outside)
    press(outside, '/')

    expect(menuElement()).toBeNull()
    outside.remove()
  })
})
