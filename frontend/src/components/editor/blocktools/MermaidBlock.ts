/**
 * Mermaid diagram block tool.
 *
 * Stores the diagram source as `{ code, lang: 'mermaid' }` — the same shape
 * the markdown codec maps ` ```mermaid ` fenced blocks to — so a mermaid
 * block round-trips to markdown and back unchanged. The block shows the
 * rendered diagram (capped and centred) with an **Edit source** button that
 * opens the source in an overlay with a live preview. Clicking the diagram
 * enlarges it in the shared zoom/pan dialog. Rendering goes through
 * `renderMermaidDiagramSource` (same mermaid module the rest of the app uses;
 * strict security level preserved).
 */

import type { API, BlockTool, BlockToolData } from '@editorjs/editorjs'
import { openDiagramLightbox } from '../../../lib/diagramLightbox'
import { renderMermaidDiagramSource } from '../../../lib/mermaid'

export interface MermaidBlockData extends BlockToolData {
  code: string
  lang: string
}

const INVALID_SOURCE_MESSAGE =
  'Invalid mermaid source — fix the diagram to see the preview.'

export class MermaidBlock implements BlockTool {
  private api: API
  private data: MermaidBlockData
  private readOnly: boolean
  private nodes: {
    holder: HTMLElement
    preview: HTMLElement | null
  } = { holder: null as unknown as HTMLElement, preview: null }
  /** Guards the inline preview against a superseded render. */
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
    preview.title = 'Click to enlarge'
    preview.addEventListener('click', () => this.openPreview())
    preview.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        this.openPreview()
      }
    })

    // Read-only readers get the diagram but no source affordance.
    if (!this.readOnly) {
      const editButton = document.createElement('button')
      editButton.type = 'button'
      editButton.classList.add('flow-mermaid-block-open')
      editButton.textContent = 'Edit source'
      editButton.addEventListener('click', () => this.openSourceEditor())
      holder.appendChild(editButton)
    }

    holder.appendChild(preview)
    this.nodes = { holder, preview }
    this.schedulePreview()
    return holder
  }

  /**
   * The preview is only a click target when it actually holds a diagram; an
   * empty or failed render must not look (or read) like a button.
   */
  private setPreviewInteractive(enabled: boolean): void {
    const preview = this.nodes.preview
    if (!preview) return
    if (enabled) {
      preview.setAttribute('role', 'button')
      preview.tabIndex = 0
      preview.setAttribute('aria-label', 'Enlarge diagram')
    } else {
      preview.removeAttribute('role')
      preview.removeAttribute('aria-label')
      preview.tabIndex = -1
    }
  }

  /** Enlarge the rendered diagram in the shared zoom/pan dialog. */
  private openPreview(): void {
    const svg = this.nodes.preview?.querySelector('svg')
    if (!svg) return
    openDiagramLightbox(svg, { label: 'Diagram preview' })
  }

  /**
   * Render `source` into `target`, dropping the result when `isStale` says a
   * newer render or a closed surface has superseded it.
   */
  private async renderInto(
    target: HTMLElement,
    source: string,
    isStale: () => boolean,
    renderId: string,
    errorClass: string,
  ): Promise<void> {
    try {
      const { svg } = await renderMermaidDiagramSource(source, renderId)
      if (isStale()) return
      target.classList.remove(errorClass)
      target.innerHTML = svg
    } catch {
      if (isStale()) return
      target.classList.add(errorClass)
      target.textContent = INVALID_SOURCE_MESSAGE
    }
  }

  /** Debounced inline preview render; keeps monotonically increasing ids. */
  private schedulePreview(): void {
    if (this.previewTimer !== null) window.clearTimeout(this.previewTimer)
    const preview = this.nodes.preview
    if (!preview) return
    const source = this.data.code
    if (source.trim() === '') {
      preview.innerHTML = ''
      preview.classList.remove('flow-mermaid-block-preview--error')
      this.setPreviewInteractive(false)
      return
    }
    this.previewTimer = window.setTimeout(() => {
      const sequence = ++this.renderSequence
      void this.renderInto(
        preview,
        source,
        () => sequence !== this.renderSequence || this.data.code !== source,
        `flow-mermaid-${Date.now()}-${sequence}`,
        'flow-mermaid-block-preview--error',
      ).then(() => {
        if (sequence === this.renderSequence && preview.querySelector('svg') !== null) {
          this.setPreviewInteractive(true)
        }
      })
    }, 250)
  }

  /**
   * Edit the diagram source in an overlay with a live preview. The source is
   * hidden in the block itself so the diagram leads; `this.data.code` is the
   * single source of truth, written on every keystroke.
   */
  private openSourceEditor(): void {
    const overlay = document.createElement('div')
    overlay.classList.add('flow-mermaid-editor-overlay')
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-modal', 'true')
    overlay.setAttribute('aria-label', 'Mermaid source editor')

    const panel = document.createElement('div')
    panel.classList.add('flow-mermaid-editor-panel')

    const textarea = document.createElement('textarea')
    textarea.classList.add('flow-mermaid-editor-source')
    textarea.value = this.data.code
    textarea.placeholder = 'graph TD; A-->B;'
    textarea.spellcheck = false

    const preview = document.createElement('div')
    preview.classList.add('flow-mermaid-editor-preview')

    const closeButton = document.createElement('button')
    closeButton.type = 'button'
    closeButton.classList.add('flow-mermaid-editor-close')
    closeButton.textContent = 'Close editor'

    panel.appendChild(textarea)
    panel.appendChild(preview)
    panel.appendChild(closeButton)
    overlay.appendChild(panel)
    document.body.appendChild(overlay)

    let closed = false
    let editorSequence = 0
    let editorTimer: number | null = null

    const scheduleEditorPreview = () => {
      if (editorTimer !== null) window.clearTimeout(editorTimer)
      const source = textarea.value
      if (source.trim() === '') {
        preview.innerHTML = ''
        preview.classList.remove('flow-mermaid-editor-preview--error')
        return
      }
      editorTimer = window.setTimeout(() => {
        const sequence = ++editorSequence
        void this.renderInto(
          preview,
          source,
          () => sequence !== editorSequence,
          `flow-mermaid-editor-${Date.now()}-${sequence}`,
          'flow-mermaid-editor-preview--error',
        )
      }, 250)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    const close = () => {
      if (closed) return
      closed = true
      // Drop any pending render before the panel goes away.
      if (editorTimer !== null) window.clearTimeout(editorTimer)
      document.removeEventListener('keydown', onKeyDown)
      overlay.remove()
      this.schedulePreview()
    }

    textarea.addEventListener('input', () => {
      this.data.code = textarea.value
      scheduleEditorPreview()
    })
    closeButton.addEventListener('click', close)
    document.addEventListener('keydown', onKeyDown)
    // Clicking the dim backdrop closes; clicks on the panel do not.
    overlay.addEventListener('pointerdown', (event) => {
      if (event.target === overlay) close()
    })

    scheduleEditorPreview()
    textarea.focus()
  }

  save(): MermaidBlockData {
    return { code: this.data.code, lang: 'mermaid' }
  }

  removed(): void {
    if (this.previewTimer !== null) window.clearTimeout(this.previewTimer)
    // Invalidate any in-flight render so it cannot paint into a detached node.
    this.renderSequence += 1
    void this.api
  }
}
