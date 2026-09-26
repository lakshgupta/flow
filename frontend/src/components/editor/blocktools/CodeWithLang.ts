/**
 * Minimal Editor.js code tool that preserves the fence language.
 *
 * The official @editorjs/code tool stores only `{ code }`, which would drop
 * `mermaid` / `excalidraw` / language annotations on every save and break
 * the markdown codec's round-trip guarantee. This tool stores `{ code, lang }`
 * and renders a plain textarea. Task 3's custom tools layer preview rendering
 * (mermaid/excalidraw) on top of this same data shape.
 */

import type { API, BlockTool, BlockToolData, ToolConfig } from '@editorjs/editorjs'

export interface CodeWithLangData extends BlockToolData {
  code: string
  lang: string
}

export class CodeWithLang implements BlockTool {
  private api: API
  private data: CodeWithLangData
  private readOnly: boolean

  static get toolbox() {
    return {
      title: 'Code',
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',
    }
  }

  static get isReadOnlySupported() {
    return true
  }

  constructor({ data, api, readOnly }: { data?: Partial<CodeWithLangData>; api: API; readOnly?: boolean; config?: ToolConfig }) {
    this.api = api
    this.readOnly = readOnly === true
    this.data = { code: data?.code ?? '', lang: data?.lang ?? '' }
  }

  render(_readOnly?: boolean): HTMLElement {
    const holder = document.createElement('div')
    holder.classList.add('flow-code-block')
    const textarea = document.createElement('textarea')
    textarea.value = this.data.code
    textarea.placeholder = 'Code…'
    textarea.rows = Math.max(3, this.data.code.split('\n').length)
    textarea.readOnly = this.readOnly
    textarea.addEventListener('input', () => {
      this.data.code = textarea.value
      textarea.rows = Math.max(3, textarea.value.split('\n').length)
    })
    // Tab inserts two spaces instead of leaving the block (parity with the
    // old tab-key keymap behavior for code blocks).
    textarea.addEventListener('keydown', (event) => {
      if (event.key === 'Tab' && !event.shiftKey) {
        event.preventDefault()
        const { selectionStart, selectionEnd, value } = textarea
        textarea.value = `${value.slice(0, selectionStart)}  ${value.slice(selectionEnd)}`
        textarea.selectionStart = textarea.selectionEnd = selectionStart + 2
        this.data.code = textarea.value
      }
    })
    holder.appendChild(textarea)
    return holder
  }

  save(): CodeWithLangData {
    // this.data is kept current by the textarea's input handler.
    return { code: this.data.code, lang: this.data.lang }
  }

  /** Render read-only view as a <pre><code> with the language annotation. */
  static get sanitize() {
    return {
      code: true,
    }
  }
}
