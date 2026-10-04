/**
 * Excalidraw drawing block tool.
 *
 * Stores the same JSON envelope the app's excalidraw sections persist
 * (`{ elements, appState, files, flowTitle, flowCanvasHeight }`) inside a
 * code block with `lang: 'excalidraw'`, which the markdown codec maps to/from
 * ` ```excalidraw ` fenced blocks — so drawings round-trip to markdown.
 *
 * The block shows the drawing inline as an SVG thumbnail (the shared print
 * export path), an inline title field backed by the envelope's `flowTitle`, and
 * edits the scene in a fixed-position overlay opened from the "Edit drawing"
 * button. Clicking the thumbnail opens a large dialog where the drawing can be
 * zoomed and panned; both are scoped to that dialog, so the document itself
 * never zooms or scrolls.
 */

import type { API, BlockTool, BlockToolData } from '@editorjs/editorjs'
import { openDiagramLightbox } from '../../../lib/diagramLightbox'
import { renderExcalidrawScene } from '../../../lib/excalidraw-render'
import { createTitleField } from './titleField'

export interface ExcalidrawBlockData extends BlockToolData {
  code: string
  lang: string
}

type SceneEnvelope = {
  elements?: unknown[]
  flowTitle?: unknown
}

type ParsedEnvelope = {
  elementCount: number
  title: string
  /**
   * False only for content we must not rewrite. Empty content is writable: a
   * brand-new block has no envelope yet and still deserves a title.
   */
  parsed: boolean
}

/** Parse the envelope defensively; corrupt content yields an empty scene. */
function parseEnvelope(text: string): ParsedEnvelope {
  if (text.trim() === '') return { elementCount: 0, title: '', parsed: true }
  try {
    const data = JSON.parse(text) as SceneEnvelope | null
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      return { elementCount: 0, title: '', parsed: false }
    }
    return {
      elementCount: Array.isArray(data.elements) ? data.elements.length : 0,
      title: typeof data.flowTitle === 'string' ? data.flowTitle.trim() : '',
      parsed: true,
    }
  } catch {
    return { elementCount: 0, title: '', parsed: false }
  }
}

/**
 * Store `title` in the envelope's `flowTitle`, or remove the key when the title
 * is cleared. Unparsable content is returned untouched: a title must never be
 * written into a scene we cannot read.
 */
export function setEnvelopeTitle(text: string, title: string): string {
  if (!parseEnvelope(text).parsed) return text

  const envelope = (text.trim() === '' ? {} : JSON.parse(text)) as Record<string, unknown>
  const normalized = title.replace(/\s+/g, ' ').trim()
  if (normalized === '') {
    delete envelope.flowTitle
    // A title was the only thing this envelope carried, so clearing it returns
    // the block to the empty state it started in.
    return Object.keys(envelope).length === 0 ? '' : JSON.stringify(envelope)
  }

  envelope.flowTitle = normalized
  return JSON.stringify(envelope)
}

export class ExcalidrawBlock implements BlockTool {
  private api: API
  private data: ExcalidrawBlockData
  private readOnly: boolean
  private nodes: {
    holder: HTMLElement
    preview: HTMLElement | null
    summary: HTMLElement | null
  } = { holder: null as unknown as HTMLElement, preview: null, summary: null }
  /** Control row holding the edit button and the title field (edit mode only). */
  private actionsRow: HTMLElement | null = null
  /** The inline title control, replaced in place whenever the title changes. */
  private titleField: HTMLElement | null = null
  /** Guards against a late export painting a superseded scene. */
  private renderSequence = 0
  /** Closes the canvas overlay while it is open; null once it is closed. */
  private closeCanvas: (() => void) | null = null
  /** Set once the block is torn down, so a late close does not repaint it. */
  private disposed = false

  static get toolbox() {
    return {
      title: 'Excalidraw drawing',
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><circle cx="11" cy="11" r="2"/></svg>',
    }
  }

  static get isReadOnlySupported() {
    return true
  }

  constructor({ data, api, readOnly }: { data?: Partial<ExcalidrawBlockData>; api: API; readOnly?: boolean }) {
    this.api = api
    this.readOnly = readOnly === true
    this.data = { code: data?.code ?? '', lang: 'excalidraw' }
  }

  render(): HTMLElement {
    const holder = document.createElement('div')
    holder.classList.add('flow-excalidraw-block')

    // While empty this is `display: none` (see styles), so it stays out of the
    // tab order until there is a drawing to enlarge.
    const preview = document.createElement('div')
    preview.classList.add('flow-excalidraw-block-preview')
    preview.setAttribute('role', 'button')
    preview.tabIndex = 0
    preview.setAttribute('aria-label', 'Enlarge drawing')
    preview.title = 'Click to enlarge'
    preview.addEventListener('click', () => this.openPreviewDialog())
    preview.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        this.openPreviewDialog()
      }
    })

    const summary = document.createElement('div')
    summary.classList.add('flow-excalidraw-block-summary')
    this.renderSummary(summary)

    // Read-only readers get the drawing but no edit affordance, and so no
    // control row either: the static title needs no button to sit beside.
    if (!this.readOnly) {
      const actions = document.createElement('div')
      actions.classList.add('flow-diagram-block-actions')
      const editButton = document.createElement('button')
      editButton.type = 'button'
      editButton.classList.add('flow-excalidraw-block-open')
      editButton.textContent = 'Edit drawing'
      editButton.addEventListener('click', () => this.openCanvas())
      actions.appendChild(editButton)
      this.actionsRow = actions
      holder.appendChild(actions)
    }

    holder.appendChild(preview)
    holder.appendChild(summary)
    this.nodes = { holder, preview, summary }
    this.mountTitleField()
    this.renderPreview()
    return holder
  }

  /**
   * Place the title field beside the edit button (or replace the mounted one),
   * reading the stored title back out of the envelope.
   */
  private mountTitleField(): void {
    const { title, parsed } = parseEnvelope(this.data.code)
    const field = createTitleField({
      value: title,
      readOnly: this.readOnly,
      disabled: !parsed,
      onCommit: (next) => this.commitTitle(next),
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

  /** The title lives in the envelope, so committing rewrites the stored JSON. */
  private commitTitle(title: string): void {
    this.data.code = setEnvelopeTitle(this.data.code, title)
    if (this.nodes.summary) this.renderSummary(this.nodes.summary)
    this.renderPreview()
  }

  /**
   * The element count only: the title has its own field now, so repeating it
   * here would print it twice.
   */
  private renderSummary(summary: HTMLElement): void {
    const { elementCount } = parseEnvelope(this.data.code)
    summary.textContent =
      elementCount > 0
        ? `${elementCount} element${elementCount === 1 ? '' : 's'}`
        : 'Empty drawing — open the canvas to sketch.'
  }

  /**
   * Render the stored scene as an inline SVG thumbnail. Empty scenes leave the
   * host empty (and hidden); a failed export keeps the summary text.
   */
  private renderPreview(): void {
    const preview = this.nodes.preview
    if (!preview) return
    const source = this.data.code
    const sequence = ++this.renderSequence
    if (parseEnvelope(source).elementCount === 0) {
      preview.innerHTML = ''
      preview.classList.remove('flow-excalidraw-block-preview--error')
      return
    }
    void renderExcalidrawScene(source)
      .then((rendered) => {
        if (sequence !== this.renderSequence) return // superseded by a newer render
        preview.classList.remove('flow-excalidraw-block-preview--error')
        if (rendered === null) {
          preview.textContent = 'Preview unavailable — open the drawing to inspect it.'
          preview.classList.add('flow-excalidraw-block-preview--error')
          return
        }
        preview.innerHTML = rendered.svg
      })
      .catch(() => {
        if (sequence !== this.renderSequence) return
        preview.textContent = 'Preview unavailable — open the drawing to inspect it.'
        preview.classList.add('flow-excalidraw-block-preview--error')
      })
  }

  /** Enlarge the thumbnail in the shared zoom/pan dialog. */
  private openPreviewDialog(): void {
    const svg = this.nodes.preview?.querySelector('svg')
    if (!svg) return
    openDiagramLightbox(svg, { label: 'Drawing preview' })
  }

  /** Mount the Excalidraw canvas in a modal overlay and edit the scene. */
  private openCanvas(): void {
    // One canvas at a time: a second open would otherwise orphan the first
    // overlay's close handle and leak its React root.
    this.closeCanvas?.()

    const overlay = document.createElement('div')
    overlay.classList.add('flow-excalidraw-overlay')

    const panel = document.createElement('div')
    panel.classList.add('flow-excalidraw-panel')

    const canvasHost = document.createElement('div')
    canvasHost.classList.add('flow-excalidraw-canvas-host')

    // The React root lives only while the overlay is open; `close` unmounts it
    // exactly once. The unmount has to wait for the mount to finish (and must
    // not run before it), so close tracks the mounted root instead of chaining
    // the unmount off the mount promise — a mount-time unmount discards the
    // scheduled render and the canvas stays blank.
    let mountedRoot: { unmount: () => void } | null = null
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      this.closeCanvas = null
      void rootMountPromise.then(() => {
        mountedRoot?.unmount()
        mountedRoot = null
        overlay.remove()
        // Repainting the block's own controls only makes sense while the block
        // is still mounted; teardown closes the canvas on the way out.
        if (this.disposed) return
        // Pick up whatever the canvas changed while it was open. The field is
        // re-mounted because a corrupt envelope becomes readable once the
        // canvas has written a valid one.
        this.mountTitleField()
        if (this.nodes.summary) this.renderSummary(this.nodes.summary)
        this.renderPreview()
      })
    }
    this.closeCanvas = close
    const closeButton = document.createElement('button')
    closeButton.type = 'button'
    closeButton.textContent = 'Close editor'
    closeButton.classList.add('flow-excalidraw-close')
    closeButton.addEventListener('click', close)

    panel.appendChild(canvasHost)
    panel.appendChild(closeButton)
    overlay.appendChild(panel)
    document.body.appendChild(overlay)

    // Lazy-load React (already in the bundle) and Excalidraw, then render the
    // canvas with the persisted scene; serialize back on every change so the
    // envelope in this.data stays current (saved on block save).
    const rootMountPromise = Promise.all([
      import('react'),
      import('react-dom/client'),
      import('@excalidraw/excalidraw'),
      import('@excalidraw/excalidraw/index.css'),
    ])
      .then(async ([React, { createRoot }, excalidraw]) => {
        const { Excalidraw } = excalidraw
        let initialScene: unknown = { elements: [], appState: null, files: {} }
        try {
          initialScene = JSON.parse(this.data.code) as unknown
        } catch {
          // keep empty scene
        }
        const root = createRoot(canvasHost)
        // Excalidraw's props are strict (readonly element arrays, typed scene
        // state); the envelope is intentionally loose JSON, so cast at this
        // boundary — parse errors above already fall back to an empty scene.
        /* eslint-disable @typescript-eslint/no-explicit-any */
        root.render(
          React.createElement(Excalidraw, {
            initialData: initialScene as any,
            onChange: (
              elements: readonly unknown[],
              appState: any,
              files: any,
            ) => {
              const envelope: Record<string, unknown> = {
                type: 'excalidraw',
                version: 2,
                source: 'flow',
                elements,
                appState: { viewBackgroundColor: appState?.viewBackgroundColor },
                files,
              }
              // The canvas knows nothing about the title, so every rebuild has
              // to carry it over or the first edit would erase it. An unset
              // title stays absent rather than becoming an empty string.
              const { title } = parseEnvelope(this.data.code)
              if (title !== '') envelope.flowTitle = title
              envelope.flowCanvasHeight = 480
              this.data.code = JSON.stringify(envelope)
              if (this.nodes.summary) this.renderSummary(this.nodes.summary)
            },
          }),
        )
        /* eslint-enable @typescript-eslint/no-explicit-any */
        mountedRoot = root
        return root
      })
      .catch((error: unknown) => {
        // Without this the block would show an empty overlay and no clue why.
        console.error('[flow] Failed to open the Excalidraw canvas', { error })
        return null
      })

    // Clicking the dim backdrop closes without needing the button.
    overlay.addEventListener('pointerdown', (event) => {
      if (event.target === overlay) close()
    })
    void this.api
  }

  save(): ExcalidrawBlockData {
    return { code: this.data.code, lang: 'excalidraw' }
  }

  /**
   * Release everything this block owns: the canvas overlay (and the React root
   * it mounted) plus any in-flight thumbnail render. Editor.js calls
   * `removed()` when the block leaves the document and `destroy()` when the
   * editor itself is destroyed — `BlockManager.destroy()` never fires
   * `removed()` — so both paths have to tear down.
   */
  private teardown(): void {
    this.disposed = true
    this.closeCanvas?.()
    // Invalidate any in-flight thumbnail render so it cannot paint into a
    // detached node.
    this.renderSequence += 1
  }

  removed(): void {
    this.teardown()
  }

  /** Editor.js calls this when the editor is destroyed, where `removed()` never fires. */
  destroy(): void {
    this.teardown()
  }
}
