import { afterEach, describe, expect, it, vi } from 'vitest'

import type { API } from '@editorjs/editorjs'

import { closeAllInlinePickers, trackInlinePicker } from './inlinePickerScope'
import { ReferenceInline } from './ReferenceInline'
import { TextColorInline } from './TextColorInline'
import { TextStyleInline } from './TextStyleInline'

function createApi(): API {
  const holder = document.createElement('div')
  holder.innerHTML = '<div class="ce-paragraph">text</div>'
  return {
    styles: { inlineToolButton: 'ce-inline-tool', inlineToolButtonActive: 'ce-inline-tool--active' },
    blocks: {
      getCurrentBlockIndex: () => 0,
      getBlockByIndex: () => ({
        id: 'block-1',
        name: 'paragraph',
        holder,
        save: async () => ({ id: 'block-1', tool: 'paragraph', data: {}, tunes: {} }),
      }),
    },
    selection: { expandToTag: vi.fn() },
  } as unknown as API
}

function selectText(element: HTMLElement): Range {
  const text = element.firstChild as Text
  const range = document.createRange()
  range.setStart(text, 0)
  range.setEnd(text, 5)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  return range
}

afterEach(() => {
  closeAllInlinePickers()
  document.body.innerHTML = ''
  window.getSelection()?.removeAllRanges()
})

describe('inlinePickerScope', () => {
  it('closes registered pickers and lets them unregister on their own', () => {
    const closed = vi.fn()
    const untrack = trackInlinePicker(closed)
    closeAllInlinePickers()
    expect(closed).toHaveBeenCalledTimes(1)

    // A closed picker that unregisters is not called by later sweeps.
    untrack()
    closeAllInlinePickers()
    expect(closed).toHaveBeenCalledTimes(1)
  })

  it('closes an open text-style menu when the editor is destroyed', () => {
    new TextStyleInline({ api: createApi() }).surround()
    expect(document.querySelector('.flow-turn-into')).not.toBeNull()

    closeAllInlinePickers()
    expect(document.querySelector('.flow-turn-into')).toBeNull()
  })

  it('closes an open text-colour palette when the editor is destroyed', () => {
    document.body.innerHTML = '<div class="ce-block"><div id="ed">Hello world</div></div>'
    const editor = document.getElementById('ed') as HTMLElement
    new TextColorInline({ api: createApi() }).surround(selectText(editor))
    expect(document.querySelector('.flow-ink-picker')).not.toBeNull()

    closeAllInlinePickers()
    expect(document.querySelector('.flow-ink-picker')).toBeNull()
  })

  it('closes an open reference picker and unwraps its temporary span', () => {
    document.body.innerHTML = '<div class="ce-block"><div id="ed" contenteditable="true">Hello world</div></div>'
    const editor = document.getElementById('ed') as HTMLElement
    new ReferenceInline({ api: createApi(), config: { documents: [] } }).surround(selectText(editor))
    expect(document.querySelector('.flow-reference-picker')).not.toBeNull()

    closeAllInlinePickers()
    expect(document.querySelector('.flow-reference-picker')).toBeNull()
    expect(editor.innerHTML).toBe('Hello world')
  })
})
