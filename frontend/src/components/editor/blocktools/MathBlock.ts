/**
 * KaTeX math block tool.
 *
 * Stores `{ code, lang: 'math' }` — the markdown codec maps ` ```math `
 * fenced blocks to this shape — so math content round-trips to markdown.
 * Renders a live KaTeX preview (display mode) beside the source editor,
 * reusing the shared `katex` dependency.
 */

import type { API, BlockTool, BlockToolData } from '@editorjs/editorjs'
import katex from 'katex'

export interface MathBlockData extends BlockToolData {
  code: string
  lang: string
}

export class MathBlock implements BlockTool {
  private api: API
  private data: MathBlockData
  private readOnly: boolean
  private nodes: {
    holder: HTMLElement
    textarea: HTMLTextAreaElement | null
    preview: HTMLElement | null
  } = { holder: null as unknown as HTMLElement, textarea: null, preview: null }

  static get toolbox() {
    return {
      title: 'Math (KaTeX)',
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v18M5 8l14 8M19 8L5 16"/></svg>',
    }
  }

  static get isReadOnlySupported() {
    return true
  }

  constructor({ data, api, readOnly }: { data?: Partial<MathBlockData>; api: API; readOnly?: boolean }) {
    this.api = api
    this.readOnly = readOnly === true
    this.data = { code: data?.code ?? '', lang: 'math' }
  }

  render(): HTMLElement {
    const holder = document.createElement('div')
    holder.classList.add('flow-math-block')

    const preview = document.createElement('div')
    preview.classList.add('flow-math-block-preview')
    this.renderPreview(preview)

    if (this.readOnly) {
      this.nodes = { holder, textarea: null, preview }
      holder.appendChild(preview)
      return holder
    }

    const textarea = document.createElement('textarea')
    textarea.value = this.data.code
    textarea.placeholder = 'e = mc^2'
    textarea.spellcheck = false
    textarea.rows = Math.max(2, this.data.code.split('\n').length)
    textarea.addEventListener('input', () => {
      this.data.code = textarea.value
      textarea.rows = Math.max(2, textarea.value.split('\n').length)
      this.renderPreview(preview)
    })

    holder.appendChild(textarea)
    holder.appendChild(preview)
    this.nodes = { holder, textarea, preview }
    return holder
  }

  private renderPreview(preview: HTMLElement): void {
    const source = this.data.code
    if (source.trim() === '') {
      preview.innerHTML = ''
      preview.classList.remove('flow-math-block-preview--error')
      return
    }
    try {
      preview.innerHTML = katex.renderToString(source, { displayMode: true, throwOnError: true })
      preview.classList.remove('flow-math-block-preview--error')
    } catch {
      preview.classList.add('flow-math-block-preview--error')
      preview.textContent = 'Invalid KaTeX source — fix the expression to see the preview.'
    }
  }

  save(): MathBlockData {
    return { code: this.data.code, lang: 'math' }
  }
}
