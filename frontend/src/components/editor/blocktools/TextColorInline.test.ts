import { afterEach, describe, expect, it, vi } from 'vitest'

import type { API } from '@editorjs/editorjs'

import { INK_TONES, inkColorValue } from '../../../lib/editorInkPalette'
import { TextColorInline } from './TextColorInline'

/** Minimal stand-in for the Editor.js API surface the tool uses. */
function createApi() {
  const expandToTag = vi.fn()
  const api = {
    styles: { inlineToolButton: 'ce-inline-tool', inlineToolButtonActive: 'ce-inline-tool--active' },
    selection: { expandToTag },
  } as unknown as API
  return { api, expandToTag }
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

function picker(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.flow-ink-picker')
  if (element === null) throw new Error('the palette is not open')
  return element
}

/** Click the palette option for a tone (or `Default`). */
function chooseTone(tone: string): void {
  const option = Array.from(picker().querySelectorAll<HTMLElement>('.flow-ink-picker-option')).find(
    (candidate) => candidate.getAttribute('aria-label') === `Text colour: ${tone}` || candidate.textContent === tone,
  )
  if (option === undefined) throw new Error(`no palette option for ${tone}`)
  option.click()
}

afterEach(() => {
  document.body.innerHTML = ''
  window.getSelection()?.removeAllRanges()
})

describe('TextColorInline', () => {
  it('wraps the selection in a span and opens the palette', () => {
    const editor = buildEditor('Hello world')
    const { api, expandToTag } = createApi()
    const text = editor.firstChild as Text

    new TextColorInline({ api }).surround(select(text, 6, text, 11))

    // Wrapped immediately, still unstyled until a tone is picked.
    expect(editor.innerHTML).toBe('Hello <span>world</span>')
    expect(expandToTag).toHaveBeenCalledTimes(1)
    expect(picker().querySelectorAll('.flow-ink-picker-option')).toHaveLength(INK_TONES.length + 1)
  })

  it('stores the palette token for the chosen tone and closes the palette', () => {
    const editor = buildEditor('Hello world')
    const { api } = createApi()
    const text = editor.firstChild as Text

    new TextColorInline({ api }).surround(select(text, 6, text, 11))
    chooseTone('teal')

    expect(editor.innerHTML).toBe('Hello <span style="color: var(--flow-ink-teal)">world</span>')
    expect(document.querySelector('.flow-ink-picker')).toBeNull()
  })

  it('colours every item of a list run with one tone', () => {
    const list = buildList()
    const contents = list.querySelectorAll<HTMLElement>('.cdx-nested-list__item-content')
    const { api } = createApi()
    const range = document.createRange()
    range.setStart(contents[0].firstChild as Text, 0)
    range.setEnd(contents[2].firstChild as Text, (contents[2].firstChild as Text).data.length)

    new TextColorInline({ api }).surround(range)
    // One palette for the whole run, not one per item.
    expect(document.querySelectorAll('.flow-ink-picker')).toHaveLength(1)
    chooseTone('violet')

    const spans = list.querySelectorAll<HTMLElement>('.cdx-nested-list__item-content > span')
    expect(spans).toHaveLength(3)
    for (const span of spans) {
      expect(span.getAttribute('style')).toBe('color: var(--flow-ink-violet)')
    }
    expect(list.querySelectorAll('.cdx-nested-list__item-content > div')).toHaveLength(0)
  })

  it('removes the colour from every item of the run', () => {
    const list = buildList()
    const contents = list.querySelectorAll<HTMLElement>('.cdx-nested-list__item-content')
    const { api } = createApi()
    const range = document.createRange()
    range.setStart(contents[0].firstChild as Text, 0)
    range.setEnd(contents[2].firstChild as Text, (contents[2].firstChild as Text).data.length)

    new TextColorInline({ api }).surround(range)
    chooseTone('teal')
    // The run is still selected after a tone is applied, so reopening the
    // palette acts on all three items again.
    const stillSelected = window.getSelection()
    expect(stillSelected?.rangeCount).toBe(1)
    new TextColorInline({ api }).surround((stillSelected as Selection).getRangeAt(0))
    chooseTone('Default')

    expect(list.querySelectorAll('.cdx-nested-list__item-content > span')).toHaveLength(0)
    expect(list.querySelectorAll('.cdx-nested-list__item-content')).toHaveLength(3)
  })

  it('offers every tone as a swatch painted with the token', () => {
    buildEditor('Hello world')
    const { api } = createApi()
    const text = document.getElementById('ed')?.firstChild as Text

    new TextColorInline({ api }).surround(select(text, 6, text, 11))

    const swatches = Array.from(picker().querySelectorAll<HTMLElement>('.flow-ink-picker-swatch'))
    expect(swatches).toHaveLength(INK_TONES.length)
    expect(swatches.map((swatch) => swatch.getAttribute('style'))).toEqual(
      INK_TONES.map((tone) => `background: ${inkColorValue(tone)}`),
    )
  })

  it('replaces the existing tone instead of nesting a second span', () => {
    const editor = buildEditor('<span style="color: var(--flow-ink-red)">Hello</span> world')
    const { api } = createApi()
    const span = editor.querySelector('span') as HTMLElement

    new TextColorInline({ api }).surround(select(span.firstChild as Text, 0, span.firstChild as Text, 5))
    chooseTone('green')

    expect(editor.querySelectorAll('span')).toHaveLength(1)
    expect(editor.innerHTML).toBe('<span style="color: var(--flow-ink-green)">Hello</span> world')
  })

  it('never nests when the selection overlaps an existing colour span', () => {
    const editor = buildEditor('before <span style="color: var(--flow-ink-red)">Hello</span> world')
    const { api } = createApi()
    const text = editor.querySelector('span')?.firstChild as Text

    // The selection starts before the coloured span and ends inside it: the
    // covered part is re-wrapped on its own rather than carrying the old span
    // into the new one, and the split leaves no empty span behind.
    new TextColorInline({ api }).surround(select(editor.firstChild as Text, 0, text, 5))
    chooseTone('violet')

    expect(editor.innerHTML).toBe('<span style="color: var(--flow-ink-violet)">before Hello</span> world')
    expect(editor.querySelector('span span')).toBeNull()
  })

  it('removes the colour with Default, keeping the text', () => {
    const editor = buildEditor('<span style="color: var(--flow-ink-red)">Hello</span> world')
    const { api } = createApi()
    const span = editor.querySelector('span') as HTMLElement

    new TextColorInline({ api }).surround(select(span.firstChild as Text, 0, span.firstChild as Text, 5))
    const reset = picker().querySelector<HTMLElement>('.flow-ink-picker-default')
    expect(reset?.textContent).toBe('Default')
    reset?.click()

    expect(editor.querySelector('span')).toBeNull()
    expect(editor.innerHTML).toBe('Hello world')
    expect(document.querySelector('.flow-ink-picker')).toBeNull()
  })

  it('leaves the run unstyled when the palette is dismissed', () => {
    const editor = buildEditor('Hello world')
    const { api } = createApi()
    const text = editor.firstChild as Text

    new TextColorInline({ api }).surround(select(text, 6, text, 11))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

    expect(document.querySelector('.flow-ink-picker')).toBeNull()
    expect(editor.innerHTML).toBe('Hello <span>world</span>')
  })

  it('dismisses the palette on a pointer press outside it', () => {
    buildEditor('Hello world')
    const { api } = createApi()
    const text = document.getElementById('ed')?.firstChild as Text

    new TextColorInline({ api }).surround(select(text, 6, text, 11))
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))

    expect(document.querySelector('.flow-ink-picker')).toBeNull()
  })

  it('ignores a collapsed selection', () => {
    const editor = buildEditor('Hello')
    const { api } = createApi()
    const text = editor.firstChild as Text

    new TextColorInline({ api }).surround(select(text, 2, text, 2))

    expect(editor.innerHTML).toBe('Hello')
    expect(document.querySelector('.flow-ink-picker')).toBeNull()
  })

  it('marks its button active while the caret is inside a colour span', () => {
    const editor = buildEditor('<span style="color: var(--flow-ink-red)">Hello</span>')
    const span = editor.querySelector('span') as HTMLElement
    select(span.firstChild as Text, 0, span.firstChild as Text, 5)

    const { api } = createApi()
    const tool = new TextColorInline({ api })
    const button = tool.render()
    document.body.appendChild(button)

    expect(tool.checkState()).toBe(true)
    expect(button.classList.contains('ce-inline-tool--active')).toBe(true)
    expect(button.textContent).toBe('A')

    window.getSelection()?.removeAllRanges()
    expect(tool.checkState()).toBe(false)
    expect(button.classList.contains('ce-inline-tool--active')).toBe(false)
  })

  it('declares the sanitize config that keeps the style on save', () => {
    expect(TextColorInline.sanitize).toEqual({ span: { style: true } })
    expect(TextColorInline.isInline).toBe(true)
    expect(TextColorInline.title).toBe('Text colour')
  })
})
