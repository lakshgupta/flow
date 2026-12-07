/**
 * Raw markdown passthrough block tool.
 *
 * The codec's losslessness guarantee: any markdown construct the structured
 * tools cannot represent (H4+ headings, raw HTML blocks, definitions, …)
 * becomes a `rawMarkdown` block holding the verbatim source slice. This tool
 * edits that slice as plain text and returns it unchanged on save, so
 * unsupported content survives round-trips byte-for-byte.
 *
 * The block is not offered in the toolbox (the `/` menu stays focused on the
 * structured tools); it appears only when a document contains such content.
 */

import type { API, BlockTool, BlockToolData } from '@editorjs/editorjs'

export interface RawMarkdownData extends BlockToolData {
  source: string
}

export class RawMarkdown implements BlockTool {
  private api: API
  private data: RawMarkdownData
  private readOnly: boolean

  static get isReadOnlySupported() {
    return true
  }

  /** Keep Enter inside the textarea instead of letting Editor.js split the
   *  block; the raw source needs to stay multi-line. */
  static get enableLineBreaks() {
    return true
  }

  constructor({ data, api, readOnly }: { data?: Partial<RawMarkdownData>; api: API; readOnly?: boolean }) {
    this.api = api
    this.readOnly = readOnly === true
    this.data = { source: data?.source ?? '' }
  }

  render(_readOnly?: boolean): HTMLElement {
    const holder = document.createElement('div')
    holder.classList.add('flow-raw-markdown-block')
    const textarea = document.createElement('textarea')
    textarea.value = this.data.source
    textarea.readOnly = this.readOnly
    textarea.rows = Math.max(1, this.data.source.split('\n').length)
    textarea.spellcheck = false
    textarea.title = 'Markdown source (stored verbatim)'
    textarea.addEventListener('input', () => {
      this.data.source = textarea.value
      textarea.rows = Math.max(1, textarea.value.split('\n').length)
    })
    holder.appendChild(textarea)
    return holder
  }

  save(): RawMarkdownData {
    // this.data is kept current by the textarea's input handler.
    return { source: this.data.source }
  }
}
