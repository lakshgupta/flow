/**
 * Mermaid diagram block tool.
 *
 * Stores the diagram source as `{ code, lang: 'mermaid' }` — the same shape
 * the markdown codec maps ` ```mermaid ` fenced blocks to — so a mermaid
 * block round-trips to markdown and back unchanged. The block shows the
 * rendered diagram (capped and centred) with an **Edit source** button that
 * opens the source in an overlay with a live preview, and an inline title field
 * whose value is stored as the source's first line — the `mermaid-title`
 * convention, which is why the title line never reaches the renderer. Clicking
 * the diagram enlarges it in the shared zoom/pan dialog. Rendering goes through
 * `renderMermaidDiagramSource` (same mermaid module the rest of the app uses;
 * strict security level preserved).
 */

import type { API, BlockTool, BlockToolData } from '@editorjs/editorjs'
import { openDiagramLightbox } from '../../../lib/diagramLightbox'
import { renderMermaidDiagramSource } from '../../../lib/mermaid'
import { splitMermaidTitle, withMermaidTitle } from '../../../lib/mermaid-title'
import { createTitleField } from './titleField'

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
  /** Control row holding the edit button and the title field (edit mode only). */
  private actionsRow: HTMLElement | null = null
  /** The inline title control, replaced in place whenever the title changes. */
  private titleField: HTMLElement | null = null
  /** Guards the inline preview against a superseded render. */
  private renderSequence = 0
  private previewTimer: number | null = null
  /** Closes the source-editor overlay while it is open; null once it is closed. */
  private closeSourceEditor: (() => void) | null = null
  /** Set once the block is torn down, so a late close does not repaint it. */
  private disposed = false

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

    // Read-only readers get the diagram but no source affordance, and so no
    // control row either: the static title needs no button to sit beside.
    if (!this.readOnly) {
      const actions = document.createElement('div')
      actions.classList.add('flow-diagram-block-actions')
      const editButton = document.createElement('button')
      editButton.type = 'button'
      editButton.classList.add('flow-mermaid-block-open')
      editButton.textContent = 'Edit source'
      editButton.addEventListener('click', () => this.openSourceEditor())
      actions.appendChild(editButton)
      this.actionsRow = actions
      holder.appendChild(actions)
    }

    holder.appendChild(preview)
    this.nodes = { holder, preview }
    this.mountTitleField()
    this.schedulePreview()
    return holder
  }

  /**
   * Place the title field beside the edit button (or replace the mounted one),
   * reading the stored title back out of the source.
   */
  private mountTitleField(): void {
    const field = createTitleField({
      value: splitMermaidTitle(this.data.code).title,
      readOnly: this.readOnly,
      onCommit: (title) => this.commitTitle(title),
    })
    const previous = this.titleField
    this.titleField = field
    if (previous !== null) {
      previous.replaceWith(field)
      return
    }
    const actions = this.actionsRow
    if (actions !== null) {
      actions.appendChild(field)
      return
    }
    this.nodes.holder.insertBefore(field, this.nodes.preview)
  }

  /** Store the title as the source's first line; the line never renders. */
  private commitTitle(title: string): void {
    this.data.code = withMermaidTitle(this.data.code, title)
    this.schedulePreview()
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
    // The title line is not mermaid syntax, so only the body is rendered. The
    // staleness check still compares the raw source, because that — not the
    // stripped body — is what changes when the title changes.
    const raw = this.data.code
    const source = splitMermaidTitle(raw).source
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
        () => sequence !== this.renderSequence || this.data.code !== raw,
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
    // One editor at a time: a second open would otherwise orphan the first
    // overlay's close handle and leak it in document.body.
    this.closeSourceEditor?.()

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
      // Same split as the inline preview: the title line stays in the textarea
      // (it is part of the stored source) but never reaches mermaid.
      const source = splitMermaidTitle(textarea.value).source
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
      this.closeSourceEditor = null
      // Drop any pending render before the panel goes away.
      if (editorTimer !== null) window.clearTimeout(editorTimer)
      document.removeEventListener('keydown', onKeyDown)
      overlay.remove()
      // Repainting the block's own controls only makes sense while the block is
      // still mounted; teardown closes the overlay on the way out.
      if (this.disposed) return
      // The textarea can have added, changed, or removed the title line, so the
      // field reads the source back rather than trusting what it last showed.
      this.mountTitleField()
      this.schedulePreview()
    }
    this.closeSourceEditor = close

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

  /**
   * Release everything this block owns: the debounced inline preview, any
   * in-flight render, and the source-editor overlay. Editor.js calls
   * `removed()` when the block leaves the document and `destroy()` when the
   * editor itself is destroyed — `BlockManager.destroy()` never fires
   * `removed()` — so both paths have to tear down.
   */
  private teardown(): void {
    this.disposed = true
    this.closeSourceEditor?.()
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer)
      this.previewTimer = null
    }
    // Invalidate any in-flight render so it cannot paint into a detached node.
    this.renderSequence += 1
  }

  removed(): void {
    this.teardown()
    void this.api
  }

  /** Editor.js calls this when the editor is destroyed, where `removed()` never fires. */
  destroy(): void {
    this.teardown()
  }
}
