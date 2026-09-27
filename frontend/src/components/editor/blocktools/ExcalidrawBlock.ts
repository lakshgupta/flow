/**
 * Excalidraw drawing block tool.
 *
 * Stores the same JSON envelope the app's excalidraw sections persist
 * (`{ elements, appState, files, flowTitle, flowCanvasHeight }`) inside a
 * code block with `lang: 'excalidraw'`, which the markdown codec maps to/from
 * ` ```excalidraw ` fenced blocks — so drawings round-trip to markdown.
 *
 * The block shows the drawing inline as an SVG thumbnail (the shared print
 * export path) and edits it in a fixed-position overlay opened from the
 * "Edit drawing" button. Clicking the thumbnail opens a large dialog where the
 * drawing can be zoomed and panned; both are scoped to that dialog, so the
 * document itself never zooms or scrolls.
 */

import type { API, BlockTool, BlockToolData } from '@editorjs/editorjs'
import { renderExcalidrawScene } from '../../../lib/excalidraw-render'
import {
  fitPreviewTransform,
  panPreview,
  zoomPreviewAroundPoint,
  type PreviewTransform,
} from '../../../lib/previewZoom'

export interface ExcalidrawBlockData extends BlockToolData {
  code: string
  lang: string
}

type SceneEnvelope = {
  elements?: unknown[]
  flowTitle?: unknown
}

/** Parse the envelope defensively; corrupt content yields an empty scene. */
function parseEnvelope(text: string): { elementCount: number; title: string } {
  try {
    const data = JSON.parse(text) as SceneEnvelope
    return {
      elementCount: Array.isArray(data.elements) ? data.elements.length : 0,
      title: typeof data.flowTitle === 'string' ? data.flowTitle : '',
    }
  } catch {
    return { elementCount: 0, title: '' }
  }
}

/** Wheel-step normalization mirrored from the canvas zoom helper. */
function wheelZoomFactor(deltaY: number, deltaMode: number): number {
  const step = deltaMode === 1 ? 0.05 : deltaMode ? 1 : 0.002
  return Math.pow(2, -deltaY * step)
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
  /** Guards against a late export painting a superseded scene. */
  private renderSequence = 0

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

    // Read-only readers get the drawing but no edit affordance.
    if (!this.readOnly) {
      const editButton = document.createElement('button')
      editButton.type = 'button'
      editButton.classList.add('flow-excalidraw-block-open')
      editButton.textContent = 'Edit drawing'
      editButton.addEventListener('click', () => this.openCanvas())
      holder.appendChild(editButton)
    }

    holder.appendChild(preview)
    holder.appendChild(summary)
    this.nodes = { holder, preview, summary }
    this.renderPreview()
    return holder
  }

  private renderSummary(summary: HTMLElement): void {
    const { elementCount, title } = parseEnvelope(this.data.code)
    summary.textContent = title
      ? `Drawing: ${title} (${elementCount} element${elementCount === 1 ? '' : 's'})`
      : elementCount > 0
        ? `Drawing (${elementCount} element${elementCount === 1 ? '' : 's'})`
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

  /**
   * Clone the thumbnail into a modal with its own zoom and pan. The transform
   * lives on the dialog stage, so the document and every other block keep their
   * own scroll and zoom untouched.
   */
  private openPreviewDialog(): void {
    const sourceSvg = this.nodes.preview?.querySelector('svg')
    if (!sourceSvg) return

    const dialog = document.createElement('div')
    dialog.classList.add('flow-excalidraw-lightbox')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    dialog.setAttribute('aria-label', 'Drawing preview')

    const panel = document.createElement('div')
    panel.classList.add('flow-excalidraw-lightbox-panel')

    const toolbar = document.createElement('div')
    toolbar.classList.add('flow-excalidraw-lightbox-toolbar')

    const mkButton = (label: string, onClick: () => void): HTMLButtonElement => {
      const button = document.createElement('button')
      button.type = 'button'
      button.classList.add('flow-excalidraw-lightbox-button')
      button.textContent = label
      button.addEventListener('click', onClick)
      return button
    }

    const viewport = document.createElement('div')
    viewport.classList.add('flow-excalidraw-lightbox-viewport')

    const stage = document.createElement('div')
    stage.classList.add('flow-excalidraw-lightbox-stage')

    let transform: PreviewTransform = { scale: 1, x: 0, y: 0 }
    const apply = () => {
      stage.style.transform = `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`
    }

    const svg = sourceSvg.cloneNode(true) as SVGSVGElement
    stage.appendChild(svg)
    viewport.appendChild(stage)

    toolbar.appendChild(mkButton('Zoom out', () => zoomAtCenter(0.8)))
    toolbar.appendChild(mkButton('Zoom in', () => zoomAtCenter(1.25)))
    toolbar.appendChild(mkButton('Reset', () => resetTransform()))
    toolbar.appendChild(mkButton('Close', () => close()))

    panel.appendChild(toolbar)
    panel.appendChild(viewport)
    dialog.appendChild(panel)
    document.body.appendChild(dialog)

    const zoomAtCenter = (factor: number) => {
      const center = { x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 }
      const next = zoomPreviewAroundPoint(transform, factor, center)
      if (next === transform) return
      transform = next
      apply()
    }

    const resetTransform = () => {
      transform = fitTransform()
      apply()
    }

    // Fit only once the SVG has been laid out; before that the viewport may
    // measure zero and the fallback would leave the drawing uncentered.
    const fitTransform = (): PreviewTransform => {
      const rect = svg.getBoundingClientRect()
      return fitPreviewTransform(
        { width: rect.width, height: rect.height },
        { width: viewport.clientWidth, height: viewport.clientHeight },
      )
    }
    transform = fitTransform()
    apply()

    let closed = false
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    const close = () => {
      if (closed) return
      closed = true
      document.removeEventListener('keydown', onKeyDown)
      dialog.remove()
    }
    document.addEventListener('keydown', onKeyDown)

    // Clicking the dim backdrop closes; clicks on the panel do not.
    dialog.addEventListener('pointerdown', (event) => {
      if (event.target === dialog) close()
    })

    // Wheel zoom is scoped to the dialog viewport: preventDefault keeps the
    // document from scrolling while the pointer is over the drawing.
    viewport.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault()
        const rect = viewport.getBoundingClientRect()
        const point = { x: event.clientX - rect.left, y: event.clientY - rect.top }
        const next = zoomPreviewAroundPoint(transform, wheelZoomFactor(event.deltaY, event.deltaMode), point)
        if (next === transform) return
        transform = next
        apply()
      },
      { passive: false },
    )

    // Drag to pan, using pointer capture so the gesture survives leaving the
    // viewport bounds.
    let dragging = false
    let last = { x: 0, y: 0 }
    viewport.addEventListener('pointerdown', (event) => {
      dragging = true
      last = { x: event.clientX, y: event.clientY }
      viewport.setPointerCapture(event.pointerId)
      viewport.classList.add('flow-excalidraw-lightbox-viewport--panning')
    })
    viewport.addEventListener('pointermove', (event) => {
      if (!dragging) return
      transform = panPreview(transform, event.clientX - last.x, event.clientY - last.y)
      last = { x: event.clientX, y: event.clientY }
      apply()
    })
    const endDrag = (event: PointerEvent) => {
      if (!dragging) return
      dragging = false
      if (viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId)
      viewport.classList.remove('flow-excalidraw-lightbox-viewport--panning')
    }
    viewport.addEventListener('pointerup', endDrag)
    viewport.addEventListener('pointercancel', endDrag)
  }

  /** Mount the Excalidraw canvas in a modal overlay and edit the scene. */
  private openCanvas(): void {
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
      void rootMountPromise.then(() => {
        mountedRoot?.unmount()
        mountedRoot = null
        overlay.remove()
        // Pick up whatever the canvas changed while it was open.
        this.renderPreview()
      })
    }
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
              const envelope = {
                type: 'excalidraw',
                version: 2,
                source: 'flow',
                elements,
                appState: { viewBackgroundColor: appState?.viewBackgroundColor },
                files,
                flowCanvasHeight: 480,
              }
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

  removed(): void {
    // Invalidate any in-flight thumbnail render so it cannot paint into a
    // detached node.
    this.renderSequence += 1
  }
}
