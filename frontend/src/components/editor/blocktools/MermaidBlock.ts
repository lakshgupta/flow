/**
 * Mermaid diagram block tool.
 *
 * Stores the diagram source as `{ code, lang: 'mermaid' }` — the same shape
 * the markdown codec maps ` ```mermaid ` fenced blocks to — so a mermaid
 * block round-trips to markdown and back unchanged. Renders a live preview
 * via the shared `renderMermaidDiagramSource` helper (same mermaid module
 * instance the rest of the app uses; strict security level preserved).
 */

import type { API, BlockTool, BlockToolData } from '@editorjs/editorjs'
import { renderMermaidDiagramSource } from '../../../lib/mermaid'

export interface MermaidBlockData extends BlockToolData {
  code: string
  lang: string
}

export class MermaidBlock implements BlockTool {
  private api: API
  private data: MermaidBlockData
  private readOnly: boolean
  private nodes: {
    holder: HTMLElement
    textarea: HTMLTextAreaElement | null
    preview: HTMLElement | null
  } = { holder: null as unknown as HTMLElement, textarea: null, preview: null }
  private renderSequence = 0
  private previewTimer: number | null = null

  static get toolbox() {
    return {
      title: 'Mermaid diagram',
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="8.5" y="14" width="7" height="7"/><path d="M6.5 10v2h11v-2M12 12v2"/></svg>',
    }
  }

  static get isReadOnlySupported() {
    return true
  }

  constructor({ data, api, readOnly }: { data?: Partial<MermaidBlockData>; api: API; readOnly?: boolean }) {
    this.api = api
    this.readOnly = readOnly === true
    this.data = { code: data?.code ?? '', lang: 'mermaid' }
  }

  render(): HTMLElement {
    const holder = document.createElement('div')
    holder.classList.add('flow-mermaid-block')

    const preview = document.createElement('div')
    preview.classList.add('flow-mermaid-block-preview')

    if (this.readOnly) {
      // Read-only view shows just the rendered diagram.
      this.nodes = { holder, textarea: null, preview }
      holder.appendChild(preview)
      this.schedulePreview()
      return holder
    }

    const textarea = document.createElement('textarea')
    textarea.value = this.data.code
    textarea.placeholder = 'graph TD; A-->B;'
    textarea.spellcheck = false
    textarea.rows = Math.max(4, this.data.code.split('\n').length)
    textarea.addEventListener('input', () => {
      this.data.code = textarea.value
      textarea.rows = Math.max(4, textarea.value.split('\n').length)
      this.schedulePreview()
    })

    holder.appendChild(textarea)
    holder.appendChild(preview)
    this.nodes = { holder, textarea, preview }
    this.schedulePreview()
    return holder
  }

  /** Debounced preview render; keeps monotonically increasing ids for mermaid. */
  private schedulePreview(): void {
    if (this.previewTimer !== null) window.clearTimeout(this.previewTimer)
    const preview = this.nodes.preview
    if (!preview) return
    const source = this.data.code
    if (source.trim() === '') {
      preview.innerHTML = ''
      preview.classList.remove('flow-mermaid-block-preview--error')
      return
    }
    this.previewTimer = window.setTimeout(() => {
      const id = `flow-mermaid-${Date.now()}-${++this.renderSequence}`
      void renderMermaidDiagramSource(source, id)
        .then(({ svg }) => {
          if (this.data.code !== source) return // superseded by a newer edit
          preview.classList.remove('flow-mermaid-block-preview--error')
          preview.innerHTML = svg
        })
        .catch(() => {
          if (this.data.code !== source) return
          preview.classList.add('flow-mermaid-block-preview--error')
          preview.textContent = 'Invalid mermaid source — fix the diagram to see the preview.'
        })
    }, 250)
  }

  save(): MermaidBlockData {
    return { code: this.data.code, lang: 'mermaid' }
  }

  removed() {
    if (this.previewTimer !== null) window.clearTimeout(this.previewTimer)
    void this.api
  }
}
