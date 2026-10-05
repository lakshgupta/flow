import { afterEach, describe, expect, it, vi } from 'vitest'

import type { API } from '@editorjs/editorjs'

import { ReferenceInline, type ReferenceDocumentCandidate } from './ReferenceInline'

function createApi() {
  const expandToTag = vi.fn()
  const api = {
    styles: { inlineToolButton: 'ce-inline-tool', inlineToolButtonActive: 'ce-inline-tool--active' },
    selection: { findParentTag: vi.fn(() => null), expandToTag },
  } as unknown as API
  return { api, expandToTag }
}

function buildEditor(html: string): HTMLElement {
  document.body.innerHTML = `<div class="ce-block"><div class="ce-block__content"><div id="ed" contenteditable="true">${html}</div></div></div>`
  return document.getElementById('ed') as HTMLElement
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

const CANDIDATES: ReferenceDocumentCandidate[] = [
  { id: 'doc-1', title: 'Design note', graph: 'design' },
  { id: 'doc-2', title: 'Plan note', graph: 'development' },
]

afterEach(() => {
  document.body.innerHTML = ''
  window.getSelection()?.removeAllRanges()
})

describe('ReferenceInline', () => {
  it('wraps the selection and offers the candidate documents', () => {
    const editor = buildEditor('Hello world')
    const { api } = createApi()
    const text = editor.firstChild as Text

    new ReferenceInline({ api, config: { documents: CANDIDATES } }).surround(select(text, 6, text, 11))

    const wrapper = editor.querySelector('span')
    expect(wrapper).not.toBeNull()
    const picker = document.querySelector('.flow-reference-picker')
    expect(picker).not.toBeNull()
    const options = document.querySelectorAll('.flow-reference-picker-option')
    expect([...options].map((o) => o.textContent)).toEqual(['Design note', 'Plan note'])
  })

  it('produces an anchor whose text is exactly the selected text', () => {
    const editor = buildEditor('Hello world')
    const { api, expandToTag } = createApi()
    const text = editor.firstChild as Text

    const tool = new ReferenceInline({ api, config: { documents: CANDIDATES } })
    tool.surround(select(text, 6, text, 11))

    const option = document.querySelectorAll<HTMLElement>('.flow-reference-picker-option')[1]
    option.click()

    const anchor = editor.querySelector('a')
    expect(anchor).not.toBeNull()
    expect(anchor?.textContent).toBe('world')
    expect(anchor?.getAttribute('href')).toContain('#flow-reference?')
    expect(anchor?.getAttribute('href')).toContain('target=doc-2')
    expect(expandToTag).toHaveBeenCalledTimes(1)
    // The picker must not survive in the document after selection.
    expect(document.querySelector('.flow-reference-picker')).toBeNull()
    expect(editor.innerHTML).not.toContain('flow-reference-picker')
    expect(decodeURIComponent(anchor?.getAttribute('href') ?? '')).toContain('token=[[doc-2]]')
  })

  it('dismisses without leaving a temporary span around the selected text', () => {
    const editor = buildEditor('Hello world')
    const { api } = createApi()
    const text = editor.firstChild as Text
    new ReferenceInline({ api, config: { documents: [] } }).surround(select(text, 6, text, 11))

    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))

    expect(editor.innerHTML).toBe('Hello world')
    expect(document.querySelector('.flow-reference-picker')).toBeNull()
  })

  it('uses the latest graph when the editor is reused', () => {
    const editor = buildEditor('Hello world')
    const { api } = createApi()
    const text = editor.firstChild as Text
    let currentGraph: string | undefined = 'old-graph'
    const searchDocuments = vi.fn(async () => CANDIDATES)
    const tool = new ReferenceInline({
      api,
      config: { documents: [], graph: () => currentGraph, searchDocuments },
    })
    tool.surround(select(text, 6, text, 11))

    currentGraph = 'new-graph'
    const manual = document.querySelector<HTMLInputElement>('.flow-reference-picker-manual')!
    manual.value = 'target'
    manual.dispatchEvent(new Event('input', { bubbles: true }))

    expect(searchDocuments).toHaveBeenCalledWith('target', 'new-graph')
  })

  it('supports manual document id entry', () => {
    const editor = buildEditor('Hello world')
    const { api } = createApi()
    const text = editor.firstChild as Text

    const tool = new ReferenceInline({ api, config: { documents: [] } })
    tool.surround(select(text, 6, text, 11))

    const manual = document.querySelector<HTMLInputElement>('.flow-reference-picker-manual')
    expect(manual).not.toBeNull()
    manual!.value = 'manual-doc'
    manual!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

    const anchor = editor.querySelector('a')
    expect(anchor?.textContent).toBe('world')
    expect(anchor?.getAttribute('href')).toContain('target=manual-doc')
    expect(document.querySelector('.flow-reference-picker')).toBeNull()
    expect(decodeURIComponent(anchor?.getAttribute('href') ?? '')).toContain('token=[[manual-doc]]')
  })
})
