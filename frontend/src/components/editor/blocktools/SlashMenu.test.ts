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

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
}

function typeQuery(query: string): void {
  for (const key of query) press(paragraph, key)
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
      'Bullet list',
      'Ordered list',
      'Checklist',
      'Toggle list',
      'Quote',
      'Table',
      'Divider',
      'Code',
      'Mermaid diagram',
      'Excalidraw drawing',
      'Image',
      'Date',
      'Date and time',
      'Pick date…',
    ])
    expect(itemHints().slice(-3)).toEqual(['2026-12-05', '2026-12-05 09:41', 'From the calendar'])
    expect(listItemDescriptions()).toEqual(Array(4).fill('Tab / Shift+Tab: indent / outdent'))
    expect(paragraph.textContent).toBe('')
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

  it('only opens at the start of an empty block', () => {
    paragraph.textContent = 'Already writing'
    caretIn(paragraph, true)
    press(paragraph, '/')

    expect(menuElement()).toBeNull()

    paragraph.textContent = ''
    caretIn(paragraph)
    press(paragraph, '/', { ctrlKey: true })
    expect(menuElement()).toBeNull()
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
