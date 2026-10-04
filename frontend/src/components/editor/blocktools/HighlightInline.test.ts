import { afterEach, describe, expect, it, vi } from 'vitest'

import type { API } from '@editorjs/editorjs'

import { HighlightInline } from './HighlightInline'

/**
 * Minimal stand-in for the Editor.js API surface the tool uses. `parentTag` is
 * what the mocked `findParentTag` answers — the real one walks up from the
 * current selection, which the tool never inspects itself.
 */
function createApi(parentTag: HTMLElement | null = null) {
  const findParentTag = vi.fn((_tag: string) => parentTag)
  const expandToTag = vi.fn()
  const api = {
    styles: { inlineToolButton: 'ce-inline-tool', inlineToolButtonActive: 'ce-inline-tool--active' },
    selection: { findParentTag, expandToTag },
  } as unknown as API
  return { api, findParentTag, expandToTag }
}

function buildEditor(html: string): HTMLElement {
  document.body.innerHTML = `<div class="ce-block"><div class="ce-block__content"><div id="ed">${html}</div></div></div>`
  return document.getElementById('ed') as HTMLElement
}

/**
 * A `nested-list` block: one editing host per item, the shape a browser clamps
 * a selection to (see `lib/listSelection`).
 */
function buildList(): HTMLElement {
  document.body.innerHTML = `<div class="ce-block"><div class="ce-block__content">
    <ul class="cdx-nested-list">
      <li class="cdx-nested-list__item"><div class="cdx-nested-list__item-body">
        <div class="cdx-nested-list__item-content" contenteditable="true">alpha item</div>
      </div></li>
      <li class="cdx-nested-list__item"><div class="cdx-nested-list__item-body">
        <div class="cdx-nested-list__item-content" contenteditable="true">bravo item</div>
      </div></li>
      <li class="cdx-nested-list__item"><div class="cdx-nested-list__item-body">
        <div class="cdx-nested-list__item-content" contenteditable="true">charlie item</div>
      </div></li>
    </ul>
  </div></div>`
  return document.querySelector<HTMLElement>('.cdx-nested-list') as HTMLElement
}

function select(start: Node, startOffset: number, end: Node, endOffset: number): Range {
  const range = document.createRange()
  range.setStart(start, startOffset)
  range.setEnd(end, endOffset)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  return range
}

afterEach(() => {
  document.body.innerHTML = ''
  window.getSelection()?.removeAllRanges()
})

describe('HighlightInline', () => {
  it('wraps the selection in <mark>', () => {
    const editor = buildEditor('Hello world')
    const { api, expandToTag } = createApi()
    const text = editor.firstChild as Text

    new HighlightInline({ api }).surround(select(text, 6, text, 11))

    expect(editor.innerHTML).toBe('Hello <mark>world</mark>')
    expect(expandToTag).toHaveBeenCalledTimes(1)
  })

  it('unwraps an existing mark instead of nesting a second one', () => {
    const editor = buildEditor('<mark>Hello</mark> world')
    const mark = editor.querySelector('mark') as HTMLElement
    const { api, findParentTag } = createApi(mark)
    const text = mark.firstChild as Text

    new HighlightInline({ api }).surround(select(text, 0, text, 5))

    expect(findParentTag).toHaveBeenCalledWith('MARK')
    expect(editor.innerHTML).toBe('Hello world')
  })

  it('highlights every item of a list run', () => {
    const list = buildList()
    const contents = list.querySelectorAll<HTMLElement>('.cdx-nested-list__item-content')
    const { api, expandToTag } = createApi()
    const range = document.createRange()
    range.setStart(contents[0].firstChild as Text, 0)
    range.setEnd(contents[2].firstChild as Text, (contents[2].firstChild as Text).data.length)

    new HighlightInline({ api }).surround(range)

    // A single host-spanning `insertNode` would lift the whole <li> list into the
    // mark; marking item by item keeps each <li> where the list tool reads it.
    expect(list.querySelectorAll('.cdx-nested-list__item-content > mark')).toHaveLength(3)
    expect(expandToTag).toHaveBeenCalledTimes(3)
    for (const item of list.querySelectorAll('.cdx-nested-list__item')) {
      expect(item.getAttribute('data-flow-list-selected')).toBe('true')
    }
  })

  it('leaves a collapsed selection alone', () => {
    const editor = buildEditor('Hello')
    const { api } = createApi()
    const text = editor.firstChild as Text

    new HighlightInline({ api }).surround(select(text, 2, text, 2))

    expect(editor.innerHTML).toBe('Hello')
  })

  it('renders a toolbar button carrying the marker glyph, not an H', () => {
    const { api } = createApi()
    const button = new HighlightInline({ api }).render()

    expect(button.tagName).toBe('BUTTON')
    expect(button.classList.contains('ce-inline-tool')).toBe(true)
    // A marker pen: the old `H` label sat beside the text-style button's `H2`
    // and read as a second heading control.
    expect(button.querySelector('svg')).not.toBeNull()
    expect(button.textContent).toBe('')
    expect(button.title).toBe('Highlight')
    expect(button.getAttribute('aria-label')).toBe('Highlight')
  })

  it('marks its button active only while the caret is inside a mark', () => {
    const plain = createApi()
    const plainTool = new HighlightInline({ api: plain.api })
    const plainButton = plainTool.render()
    document.body.appendChild(plainButton)
    expect(plainTool.checkState()).toBe(false)
    expect(plainButton.classList.contains('ce-inline-tool--active')).toBe(false)

    // Editor.js leaves the active styling to the tool, so this is the only
    // place the class is applied.
    const mark = buildEditor('<mark>Hello</mark>').querySelector('mark') as HTMLElement
    const highlighted = createApi(mark)
    const highlightedTool = new HighlightInline({ api: highlighted.api })
    const highlightedButton = highlightedTool.render()
    document.body.appendChild(highlightedButton)
    expect(highlightedTool.checkState()).toBe(true)
    expect(highlightedButton.classList.contains('ce-inline-tool--active')).toBe(true)
  })

  it('declares the sanitize config that keeps <mark> on save', () => {
    expect(HighlightInline.sanitize).toEqual({ mark: true })
    expect(HighlightInline.isInline).toBe(true)
    expect(HighlightInline.title).toBe('Highlight')
  })
})
