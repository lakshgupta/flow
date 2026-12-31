/**
 * The PDF reader inside a `pdf` block.
 *
 * The block used to render the browser's own viewer in an `<embed>`. That
 * surface belongs to the browser: it has its own zoom, but the block cannot
 * read it, resize it or reach the text, so nothing could be highlighted. This
 * reader draws the pages itself with pdf.js and owns what the block needs:
 *
 *   - pages as canvases with a text layer, so text can be selected;
 *   - zoom in / out / fit, reported back so the block stores it;
 *   - a height grip, reported back so the block stores it;
 *   - highlights: a selection becomes page-fraction rectangles, and a click
 *     on one opens a comment popover; all controls are icon buttons.
 *
 * pdf.js is loaded lazily: the first reader a document expands downloads the
 * engine and the worker, and a document that only names PDFs downloads neither.
 *
 * Everything here is plain DOM so it can live inside the Editor.js block tool;
 * the data shapes come from `blockEditor/pdfAnnotations`.
 */

import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist'

import { pdfIcon, type PdfIconName } from './PdfIcons'

type PdfJsModule = typeof import('pdfjs-dist')

import {
  newPdfHighlightId,
  normalizePdfHeight,
  normalizePdfHighlights,
  normalizePdfZoom,
  PDF_DEFAULT_HEIGHT,
  PDF_FIT_WIDTH,
  PDF_HIGHLIGHT_COLORS,
  PDF_MAX_ZOOM,
  PDF_MIN_ZOOM,
  PDF_ZOOM_STEP,
  type PdfHighlight,
  type PdfHighlightColor,
  type PdfRect,
} from '../../../blockEditor/pdfAnnotations'

/** How far from the viewport a page still renders eagerly. */
const PAGE_MARGIN = '400px'

/** Maximum number of pages drawing at once; more only competes for the main thread. */
const MAX_CONCURRENT_RENDERS = 2

/** Cap the canvas backing scale so a 3× display does not quadruple PDF paint cost. */
const MAX_CANVAS_RATIO = 2

let pdfjsPromise: Promise<PdfJsModule> | null = null

/** Load pdf.js once per document session and configure its worker. */
function loadPdfjs(): Promise<PdfJsModule> {
  pdfjsPromise ??= import('pdfjs-dist').then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
    return pdfjs
  })
  return pdfjsPromise
}

export interface PdfReaderOptions {
  url: string
  zoom?: number
  height?: number
  highlights?: PdfHighlight[]
  readOnly?: boolean
  /** Fill the container height instead of using the stored pixel height. */
  fillHeight?: boolean
  /** Show the drag grip under the reader. */
  showGrip?: boolean
  /** Called after the reader changed its own state (zoom, height, highlights). */
  onChange?: () => void
  /** Called once the page count is known, for the header. */
  onPageCount?: (count: number) => void
  /** Called when the file cannot be read. */
  onError?: (message: string) => void
}

/** One page of the reader: its wrapper, the layers and its highlights. */
interface PageView {
  number: number
  wrapper: HTMLElement
  canvas: HTMLCanvasElement
  textLayer: HTMLElement
  highlightLayer: HTMLElement
  width: number
  height: number
  rendered: boolean
  rendering: boolean
  page: PDFPageProxy | null
  renderTask: RenderTask | null
}

/** A caret position inside the text layer. */
interface TextPosition {
  node: Node
  offset: number
}

/** A selection turned into highlights, one per page it touches. */
interface PendingSelection {
  highlights: PdfHighlight[]
  /** Where the colour bar should appear, in client coordinates. */
  anchor: { left: number; top: number }
}

/**
 * The colour bar keeps its three buttons in one row; its labels are the colour
 * names, which is also what a screen reader announces.
 */
const COLOR_LABEL: Record<PdfHighlightColor, string> = {
  amber: 'Amber highlight',
  green: 'Green highlight',
  blue: 'Blue highlight',
}

export class PdfReader {
  private readonly root: HTMLElement
  private readonly options: PdfReaderOptions
  private readonly fillHeight: boolean
  private readonly showGrip: boolean
  private bar: HTMLElement
  private zoomLabel: HTMLElement
  private scroll: HTMLElement
  private pagesHost: HTMLElement
  private selectionBar: HTMLElement
  private popover: HTMLElement | null = null
  private grip: HTMLButtonElement

  private pdf: PDFDocumentProxy | null = null
  private pdfjs: PdfJsModule | null = null
  private views: PageView[] = []
  private readonly pagePromises = new Map<number, Promise<PDFPageProxy>>()
  private renderQueue: PageView[] = []
  private activeRenders = 0
  private layoutVersion = 0
  private observer: IntersectionObserver | null = null
  private resizeObserver: ResizeObserver | null = null
  private laidOutWidth = 0
  private resizeTimer: number | undefined
  private needsVisibleRefresh = false
  private highlights: PdfHighlight[]
  private zoom: number
  private height: number
  private selection: PendingSelection | null = null
  private dragAnchor: TextPosition | null = null
  private destroyed = false
  private detachDrag: (() => void) | null = null

  constructor(container: HTMLElement, options: PdfReaderOptions) {
    this.options = options
    this.fillHeight = options.fillHeight === true
    this.showGrip = options.showGrip !== false
    this.highlights = normalizePdfHighlights(options.highlights)
    this.zoom = normalizePdfZoom(options.zoom)
    this.height = normalizePdfHeight(options.height)

    this.root = document.createElement('div')
    this.root.className = this.fillHeight ? 'flow-pdf-reader flow-pdf-reader-fill' : 'flow-pdf-reader'
    this.root.dataset.zoomMode = this.zoom === PDF_FIT_WIDTH ? 'fit' : 'fixed'
    // The pages are a text surface: a pointerdown there must not turn into
    // "select this block", which would cancel the selection (`blockCaretNavigation`).
    this.root.dataset.flowOwnPointer = 'true'

    this.bar = document.createElement('div')
    this.bar.className = 'flow-pdf-reader-bar'
    this.bar.append(
      this.buildZoomButton('minus', 'Zoom out', () => this.setZoom(this.currentZoom() - PDF_ZOOM_STEP)),
      (this.zoomLabel = document.createElement('span')),
      this.buildZoomButton('plus', 'Zoom in', () => this.setZoom(this.currentZoom() + PDF_ZOOM_STEP)),
      // The zoom label also reads "Fit" while the page fits the column, so the
      // button names the fit, not just repeats the label.
      this.buildZoomButton('fitWidth', 'Fit width', () => this.setZoom(PDF_FIT_WIDTH)),
    )
    this.zoomLabel.className = 'flow-pdf-zoom-label'
    this.zoomLabel.setAttribute('aria-live', 'polite')

    this.scroll = document.createElement('div')
    this.scroll.className = 'flow-pdf-scroll'
    if (!this.fillHeight) this.scroll.style.height = `${this.height}px`

    this.pagesHost = document.createElement('div')
    this.pagesHost.className = 'flow-pdf-pages'
    this.pagesHost.addEventListener('mousedown', this.handlePageMouseDown)
    this.scroll.appendChild(this.pagesHost)

    this.selectionBar = document.createElement('div')
    this.selectionBar.className = 'flow-pdf-selection-bar'
    this.selectionBar.hidden = true
    for (const color of PDF_HIGHLIGHT_COLORS) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'flow-pdf-highlight-color'
      button.dataset.color = color
      button.setAttribute('aria-label', COLOR_LABEL[color])
      button.title = COLOR_LABEL[color]
      button.addEventListener('pointerdown', (event) => {
        // Apply on pointerdown, before the browser can collapse the selection
        // as focus moves to the button. Keyboard activation still uses click.
        event.preventDefault()
        event.stopPropagation()
        this.applySelection(color)
      })
      button.addEventListener('mousedown', (event) => event.preventDefault())
      button.addEventListener('click', (event) => {
        event.preventDefault()
        this.applySelection(color)
      })
      this.selectionBar.appendChild(button)
    }
    const commentButton = document.createElement('button')
    commentButton.type = 'button'
    commentButton.className = 'flow-pdf-icon-button flow-pdf-icon-button-accent flow-pdf-comment-button'
    commentButton.innerHTML = pdfIcon('comment')
    commentButton.title = 'Add comment'
    commentButton.setAttribute('aria-label', 'Add comment on selected text')
    commentButton.addEventListener('pointerdown', (event) => {
      event.preventDefault()
      event.stopPropagation()
      this.applySelection('amber', true)
    })
    commentButton.addEventListener('mousedown', (event) => event.preventDefault())
    commentButton.addEventListener('click', (event) => {
      event.preventDefault()
      this.applySelection('amber', true)
    })
    this.selectionBar.appendChild(commentButton)

    this.grip = document.createElement('button')
    this.grip.type = 'button'
    this.grip.className = 'flow-pdf-height-grip'
    this.grip.setAttribute('aria-label', 'Resize PDF reader')
    this.grip.title = 'Drag to resize (or use ↑ / ↓)'
    this.grip.addEventListener('pointerdown', (event) => this.startHeightDrag(event))
    this.grip.addEventListener('keydown', (event) => this.handleGripKey(event))

    this.root.append(this.bar, this.scroll, this.selectionBar)
    if (this.showGrip) this.root.append(this.grip)
    container.appendChild(this.root)

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.destroyed) return
        const width = this.scroll.clientWidth
        if (width <= 0) {
          this.needsVisibleRefresh = true
          return
        }
        // A panel that opens in another surface hides this reader with
        // `display: none`. When it shows again, repaint from scratch so the
        // canvas pages never stay white after the panel switch.
        if (this.needsVisibleRefresh) {
          this.scheduleRefresh()
          return
        }
        if (this.zoom === PDF_FIT_WIDTH && Math.abs(width - this.laidOutWidth) > 1) {
          this.scheduleRefresh()
        }
      })
      this.resizeObserver.observe(this.scroll)
    }

    this.updateZoomLabel()
    const ownerDocument = this.root.ownerDocument
    ownerDocument.addEventListener('selectionchange', this.handleSelectionChange)
    ownerDocument.addEventListener('mouseup', this.handleSelectionChange)
    ownerDocument.addEventListener('keyup', this.handleSelectionChange)
    ownerDocument.addEventListener('pointerdown', this.handleDocumentPointerDown, true)
  }

  /** Load the file and lay out its pages (lazily rendered). */
  async open(): Promise<void> {
    let pdf: PDFDocumentProxy
    try {
      const pdfjs = await loadPdfjs()
      if (this.destroyed) return
      this.pdfjs = pdfjs
      pdf = await pdfjs.getDocument({ url: this.options.url }).promise
    } catch (error) {
      if (this.destroyed) return
      this.options.onError?.(error instanceof Error ? error.message : 'The PDF could not be read.')
      return
    }
    // destroy() can run while the document is still loading; release the proxy
    // immediately instead of leaving it alive with no reader attached.
    if (this.destroyed) {
      void pdf.destroy()
      return
    }
    this.pdf = pdf
    this.options.onPageCount?.(pdf.numPages)
    await this.layoutPages()
  }

  destroy(): void {
    this.destroyed = true
    this.layoutVersion += 1
    if (this.resizeTimer !== undefined) {
      window.clearTimeout(this.resizeTimer)
      this.resizeTimer = undefined
    }
    this.observer?.disconnect()
    this.observer = null
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    this.cancelRenders()
    this.detachDrag?.()
    this.detachDrag = null
    this.endPageDrag()
    this.pagesHost.removeEventListener('mousedown', this.handlePageMouseDown)
    const ownerDocument = this.root.ownerDocument
    ownerDocument.removeEventListener('selectionchange', this.handleSelectionChange)
    ownerDocument.removeEventListener('mouseup', this.handleSelectionChange)
    ownerDocument.removeEventListener('keyup', this.handleSelectionChange)
    ownerDocument.removeEventListener('pointerdown', this.handleDocumentPointerDown, true)
    this.pagePromises.clear()
    this.pdfjs = null
    void this.pdf?.destroy()
    this.pdf = null
    this.root.remove()
  }

  /** Current zoom percentage; `0` while the reader fits the column. */
  getZoom(): number {
    return this.zoom
  }

  getHeight(): number {
    return this.height
  }

  getHighlights(): PdfHighlight[] {
    return this.highlights
  }

  /** Apply a stored zoom (0 = fit) and lay the pages out again. */
  setZoom(zoom: number): void {
    const next = normalizePdfZoom(zoom)
    if (next === this.zoom) return
    this.zoom = next
    this.root.dataset.zoomMode = next === PDF_FIT_WIDTH ? 'fit' : 'fixed'
    this.updateZoomLabel()
    void this.layoutPages()
    this.options.onChange?.()
  }

  /** Apply a stored height. */
  setHeight(height: number): void {
    this.height = normalizePdfHeight(height)
    if (!this.fillHeight) this.scroll.style.height = `${this.height}px`
  }

  /** Render a stored highlight list (e.g. after undo). */
  setHighlights(highlights: PdfHighlight[]): void {
    this.highlights = normalizePdfHighlights(highlights)
    this.paintHighlights()
  }

  /** The zoom a − / + press starts from while the reader fits the column. */
  private currentZoom(): number {
    if (this.zoom !== PDF_FIT_WIDTH) return this.zoom
    // Fitting the column is a scale like any other; the label and the first
    // − / + press both read that scale as a percentage.
    return Math.round(this.currentScale * 100)
  }

  private buildZoomButton(icon: PdfIconName, title: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'flow-pdf-icon-button flow-pdf-zoom-button'
    button.innerHTML = pdfIcon(icon)
    button.title = title
    button.setAttribute('aria-label', title)
    button.addEventListener('click', onClick)
    return button
  }

  private updateZoomLabel(): void {
    this.zoomLabel.textContent = this.zoom === PDF_FIT_WIDTH ? 'Fit' : `${this.zoom}%`
  }


  /** The scale the pages are currently laid out with. */
  private currentScale = 1

  /** A page proxy, fetched once and reused across zoom and relayout. */
  private loadPage(number: number): Promise<PDFPageProxy> {
    const pdf = this.pdf
    if (pdf === null) return Promise.reject(new Error('The PDF is not loaded.'))
    let promise = this.pagePromises.get(number)
    if (promise === undefined) {
      promise = pdf.getPage(number)
      this.pagePromises.set(number, promise)
      promise.catch(() => {
        this.pagePromises.delete(number)
      })
    }
    return promise
  }

  /** Coalesce resize bursts and the panel show transition into one rebuild. */
  private scheduleRefresh(): void {
    if (this.resizeTimer !== undefined) window.clearTimeout(this.resizeTimer)
    this.resizeTimer = window.setTimeout(() => {
      this.resizeTimer = undefined
      if (this.destroyed) return
      const width = this.scroll.clientWidth
      if (width <= 0) {
        this.needsVisibleRefresh = true
        return
      }
      const forced = this.needsVisibleRefresh
      this.needsVisibleRefresh = false
      if (!forced && this.zoom === PDF_FIT_WIDTH && Math.abs(width - this.laidOutWidth) <= 1) return
      void this.layoutPages()
    }, 80)
  }

  /** Rebuild every page box at the current zoom, keeping the scroll place. */
  private async layoutPages(): Promise<void> {
    const pdf = this.pdf
    if (pdf === null || this.destroyed) return
    if (this.resizeTimer !== undefined) {
      window.clearTimeout(this.resizeTimer)
      this.resizeTimer = undefined
    }
    const version = ++this.layoutVersion
    this.closePopover()
    this.observer?.disconnect()
    this.observer = null
    this.cancelRenders()
    this.pagesHost.textContent = ''
    this.views = []
    this.selection = null
    this.selectionBar.hidden = true

    // One page first: its width at its own size decides the fit scale.
    let first: PDFPageProxy
    try {
      first = await this.loadPage(1)
    } catch {
      return
    }
    if (version !== this.layoutVersion || this.destroyed) return
    const base = first.getViewport({ scale: 1 })
    const scrollWidth = this.scroll.clientWidth
    this.laidOutWidth = scrollWidth
    if (scrollWidth <= 0) this.needsVisibleRefresh = true
    const available = Math.max(200, scrollWidth - 32)
    const finalScale = this.zoom === PDF_FIT_WIDTH ? available / base.width : this.zoom / 100
    this.currentScale = finalScale

    // Page proxies are cached and fetched in parallel; a long PDF no longer
    // waits for one worker round trip per page before the first page shows.
    const pagePromises: Promise<PDFPageProxy>[] = []
    for (let number = 1; number <= pdf.numPages; number += 1) {
      pagePromises.push(this.loadPage(number))
    }
    let pages: PDFPageProxy[]
    try {
      pages = await Promise.all(pagePromises)
    } catch {
      return
    }
    if (version !== this.layoutVersion || this.destroyed) return

    const fragment = document.createDocumentFragment()
    for (let index = 0; index < pages.length; index += 1) {
      const number = index + 1
      const page = pages[index]
      const viewport = page.getViewport({ scale: finalScale })
      const wrapper = document.createElement('div')
      wrapper.className = 'flow-pdf-page'
      wrapper.dataset.page = String(number)
      wrapper.style.width = `${Math.floor(viewport.width)}px`
      wrapper.style.height = `${Math.floor(viewport.height)}px`

      const canvas = document.createElement('canvas')
      canvas.className = 'flow-pdf-page-canvas'
      const textLayer = document.createElement('div')
      textLayer.className = 'flow-pdf-text-layer textLayer'
      const highlightLayer = document.createElement('div')
      highlightLayer.className = 'flow-pdf-highlight-layer'

      wrapper.append(canvas, textLayer, highlightLayer)
      fragment.appendChild(wrapper)
      this.views.push({
        number,
        wrapper,
        canvas,
        textLayer,
        highlightLayer,
        width: viewport.width,
        height: viewport.height,
        rendered: false,
        rendering: false,
        page,
        renderTask: null,
      })
    }
    this.pagesHost.appendChild(fragment)

    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const wrapper = entry.target as HTMLElement
          const view = this.views.find((item) => item.wrapper === wrapper)
          if (view !== undefined) this.queueRender(view)
        }
      },
      { root: this.scroll, rootMargin: PAGE_MARGIN },
    )
    for (const view of this.views) this.observer.observe(view.wrapper)

    this.paintHighlights()
    this.updateZoomLabel()
  }

  private queueRender(view: PageView): void {
    if (view.rendered || view.rendering || view.page === null) return
    if (!this.renderQueue.includes(view)) this.renderQueue.push(view)
    this.drainRenderQueue()
  }

  private drainRenderQueue(): void {
    while (this.activeRenders < MAX_CONCURRENT_RENDERS && this.renderQueue.length > 0) {
      const view = this.renderQueue.shift()
      if (view === undefined || view.rendered || view.rendering) continue
      void this.renderPage(view)
    }
  }

  /** Cancel queued and active page paints when the layout changes or unmounts. */
  private cancelRenders(): void {
    this.renderQueue = []
    this.activeRenders = 0
    for (const view of this.views) {
      view.renderTask?.cancel()
      view.renderTask = null
      view.rendering = false
    }
  }

  /** Draw one page: its canvas and text layer start together, then finish. */
  private async renderPage(view: PageView): Promise<void> {
    const page = view.page
    const pdfjs = this.pdfjs
    if (view.rendered || view.rendering || page === null || pdfjs === null) return
    view.rendering = true
    const version = this.layoutVersion
    this.activeRenders += 1
    const scale = this.currentScale
    const viewport = page.getViewport({ scale })
    const ratio = Math.min(view.wrapper.ownerDocument.defaultView?.devicePixelRatio ?? 1, MAX_CANVAS_RATIO)
    const canvas = view.canvas
    canvas.width = Math.floor(viewport.width * ratio)
    canvas.height = Math.floor(viewport.height * ratio)
    canvas.style.width = `${Math.floor(viewport.width)}px`
    canvas.style.height = `${Math.floor(viewport.height)}px`
    const context = canvas.getContext('2d')
    if (context === null) {
      view.rendering = false
      this.activeRenders = Math.max(0, this.activeRenders - 1)
      this.drainRenderQueue()
      return
    }
    try {
      view.textLayer.textContent = ''
      view.textLayer.style.setProperty('--total-scale-factor', String(viewport.scale))
      const renderTask = page.render({
        canvas,
        canvasContext: context,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      })
      view.renderTask = renderTask
      const textLayer = new pdfjs.TextLayer({
        textContentSource: page.streamTextContent({ includeMarkedContent: true, disableNormalization: true }),
        container: view.textLayer,
        viewport,
      })
      // WebKitGTK can measure pdf.js's 1px font probe as 0. pdf.js then sets
      // --min-font-size: 0, which collapses every text span to 0×0 so the
      // text layer has no geometry to select. Restore the stylesheet fallback.
      view.textLayer.style.setProperty('--min-font-size', '1')
      await Promise.all([renderTask.promise, textLayer.render()])
      if (!this.destroyed && version === this.layoutVersion && this.views.includes(view)) {
        view.rendered = true
        // Repaint this page's highlights after the canvas and text layer are
        // complete. A highlight made while the page was still rendering then
        // sits over the finished page instead of relying on the first pass.
        this.paintViewHighlights(view)
      }
    } catch {
      // A cancelled or failed page keeps its box; the block stays usable.
    } finally {
      view.rendering = false
      view.renderTask = null
      if (version === this.layoutVersion) {
        this.activeRenders = Math.max(0, this.activeRenders - 1)
        this.drainRenderQueue()
      }
    }
  }

  // -------------------------------------------------------------------------
  // Selection from blank page areas
  // -------------------------------------------------------------------------

  /**
   * Chromium does not start a text selection when a drag begins on the empty
   * page area (a margin, the gap between lines). Make the page itself start the
   * drag at the nearest text position, then extend the selection on each move.
   */
  private readonly handlePageMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0 || this.destroyed) return
    const target = event.target
    if (!(target instanceof Element)) return
    if (
      target.closest(
        '.flow-pdf-text-layer span, .flow-pdf-highlight, .flow-pdf-highlight-popover, button, textarea, input, select, a',
      ) !== null
    ) {
      return
    }
    const page = target.closest('.flow-pdf-page')
    if (page === null || !this.pagesHost.contains(page)) return
    const anchor = this.textPositionFromPoint(event.clientX, event.clientY)
    if (anchor === null) return
    event.preventDefault()
    this.dragAnchor = anchor
    this.setDragSelection(anchor, anchor)
    const ownerDocument = this.root.ownerDocument
    ownerDocument.addEventListener('mousemove', this.handlePageMouseMove, true)
    ownerDocument.addEventListener('mouseup', this.handlePageMouseUp, true)
    ownerDocument.defaultView?.addEventListener('blur', this.endPageDrag)
  }

  private readonly handlePageMouseMove = (event: MouseEvent): void => {
    if (this.dragAnchor === null) return
    const end = this.textPositionFromPoint(event.clientX, event.clientY)
    if (end === null) return
    event.preventDefault()
    this.setDragSelection(this.dragAnchor, end)
  }

  private readonly handlePageMouseUp = (): void => {
    if (this.dragAnchor === null) return
    this.endPageDrag()
    this.handleSelectionChange()
  }

  private readonly endPageDrag = (): void => {
    if (this.dragAnchor === null) return
    this.dragAnchor = null
    const ownerDocument = this.root.ownerDocument
    ownerDocument.removeEventListener('mousemove', this.handlePageMouseMove, true)
    ownerDocument.removeEventListener('mouseup', this.handlePageMouseUp, true)
    ownerDocument.defaultView?.removeEventListener('blur', this.endPageDrag)
  }

  /** The caret position under a point, or the nearest text when on empty paper. */
  private textPositionFromPoint(clientX: number, clientY: number): TextPosition | null {
    const direct = this.directTextPosition(clientX, clientY)
    if (direct !== null) return direct
    return this.nearestTextPosition(clientX, clientY)
  }

  /** Use the browser's caret hit test when the point is on text. */
  private directTextPosition(clientX: number, clientY: number): TextPosition | null {
    const doc = this.root.ownerDocument as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    }
    const accept = (node: Node, offset: number): TextPosition | null => {
      if (node.nodeType !== Node.TEXT_NODE || !this.root.contains(node)) return null
      const parent = node.parentElement
      if (parent === null || parent.closest('.flow-pdf-text-layer') === null) return null
      return { node, offset }
    }
    try {
      if (typeof doc.caretRangeFromPoint === 'function') {
        const range = doc.caretRangeFromPoint(clientX, clientY)
        if (range !== null) {
          const position = accept(range.startContainer, range.startOffset)
          if (position !== null) return position
        }
      }
      if (typeof doc.caretPositionFromPoint === 'function') {
        const caret = doc.caretPositionFromPoint(clientX, clientY)
        if (caret !== null) {
          const position = accept(caret.offsetNode, caret.offset)
          if (position !== null) return position
        }
      }
    } catch {
      // Fall through to the span geometry below.
    }
    return null
  }

  /** The closest text position on the page for a point in a blank area. */
  private nearestTextPosition(clientX: number, clientY: number): TextPosition | null {
    let best: HTMLElement | null = null
    let bestScore = Infinity
    for (const span of Array.from(this.pagesHost.querySelectorAll<HTMLElement>('.flow-pdf-text-layer span'))) {
      const text = span.firstChild
      if (!(text instanceof Text) || text.data.length === 0) continue
      const rect = span.getBoundingClientRect()
      if (!(rect.width > 0 && rect.height > 0)) continue
      const dy = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0
      const dx = clientX < rect.left ? rect.left - clientX : clientX > rect.right ? clientX - rect.right : 0
      const score = dy * 8 + dx
      if (score < bestScore) {
        bestScore = score
        best = span
      }
    }
    if (best === null) return null
    const node = best.firstChild
    if (!(node instanceof Text)) return null
    const rect = best.getBoundingClientRect()
    const inside = this.directTextPosition(clientX, Math.min(Math.max(clientY, rect.top), rect.bottom))
    if (inside !== null && best.contains(inside.node)) return inside
    let offset = 0
    if (clientX >= rect.right) offset = node.data.length
    else if (clientX > rect.left) {
      offset = Math.round(node.data.length * ((clientX - rect.left) / rect.width))
    }
    return { node, offset }
  }

  private setDragSelection(anchor: TextPosition, end: TextPosition): void {
    const selection = this.root.ownerDocument.getSelection()
    if (selection === null) return
    if (typeof selection.setBaseAndExtent === 'function') {
      selection.setBaseAndExtent(anchor.node, anchor.offset, end.node, end.offset)
      return
    }
    const range = this.root.ownerDocument.createRange()
    const probe = this.root.ownerDocument.createRange()
    probe.setStart(anchor.node, anchor.offset)
    probe.collapse(true)
    let endBefore = false
    try {
      endBefore = probe.comparePoint(end.node, end.offset) < 0
    } catch {
      endBefore = false
    }
    const start = endBefore ? end : anchor
    const finish = endBefore ? anchor : end
    range.setStart(start.node, start.offset)
    range.setEnd(finish.node, finish.offset)
    selection.removeAllRanges()
    selection.addRange(range)
  }

  // -------------------------------------------------------------------------
  // Highlights
  // -------------------------------------------------------------------------

  private readonly handleSelectionChange = (): void => {
    if (this.options.readOnly === true || this.destroyed) return
    const selection = this.root.ownerDocument.getSelection()
    if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) {
      this.selection = null
      this.selectionBar.hidden = true
      return
    }
    const range = selection.getRangeAt(0)
    const anchor = selection.anchorNode
    // Accept a selection that starts just outside the text layer too (for
    // example on a page margin) as long as its range reaches into the reader.
    const outside =
      (anchor === null || !this.root.contains(anchor)) &&
      !this.root.contains(range.commonAncestorContainer) &&
      !range.intersectsNode(this.root)
    if (outside) {
      this.selection = null
      this.selectionBar.hidden = true
      return
    }
    this.selection = this.selectionFromRange(range)
    if (this.selection === null || this.selection.highlights.length === 0) {
      this.selectionBar.hidden = true
      return
    }
    this.selectionBar.hidden = false
    this.placeSelectionBar(this.selection.anchor)
  }

  private placeSelectionBar(anchor: { left: number; top: number }): void {
    const rect = this.root.getBoundingClientRect()
    const width = this.selectionBar.offsetWidth || 96
    const left = Math.min(Math.max(0, anchor.left - rect.left - width / 2), rect.width - width)
    this.selectionBar.style.left = `${left}px`
    this.selectionBar.style.top = `${Math.max(0, anchor.top - rect.top - 44)}px`
  }

  /** Turn a DOM range into one highlight per page it covers. */
  private selectionFromRange(range: Range): PendingSelection | null {
    if (range.collapsed) return null
    const text = range.toString().trim()
    if (text === '') return null

    const byPage = new Map<number, PdfRect[]>()
    let anchor: { left: number; top: number } | null = null
    for (const clientRect of Array.from(range.getClientRects())) {
      if (clientRect.width < 1 || clientRect.height < 1) continue
      const center = {
        x: clientRect.left + clientRect.width / 2,
        y: clientRect.top + clientRect.height / 2,
      }
      const view = this.views.find((item) => {
        const box = item.wrapper.getBoundingClientRect()
        return center.x >= box.left && center.x <= box.right && center.y >= box.top && center.y <= box.bottom
      })
      if (view === undefined) continue
      const box = view.wrapper.getBoundingClientRect()
      const rect: PdfRect = {
        x: (clientRect.left - box.left) / box.width,
        y: (clientRect.top - box.top) / box.height,
        w: clientRect.width / box.width,
        h: clientRect.height / box.height,
      }
      const list = byPage.get(view.number) ?? []
      list.push(rect)
      byPage.set(view.number, list)
      anchor = { left: clientRect.right, top: clientRect.top }
    }
    if (byPage.size === 0 || anchor === null) return null

    const highlights: PdfHighlight[] = []
    for (const [page, rects] of byPage) {
      highlights.push({
        id: newPdfHighlightId(),
        page,
        color: 'amber',
        rects,
        text,
      })
    }
    return { highlights, anchor }
  }

  private applySelection(color: PdfHighlightColor, openComment = false): void {
    const selection = this.selection
    if (selection === null) return
    const created = selection.highlights.map((highlight) => ({ ...highlight, color }))
    this.highlights = normalizePdfHighlights([...this.highlights, ...created])
    this.clearSelection()
    this.paintHighlights()
    this.options.onChange?.()
    if (!openComment) return
    const first = created[0]
    if (first === undefined) return
    const element = Array.from(this.root.querySelectorAll<HTMLElement>('.flow-pdf-highlight')).find(
      (node) => node.dataset.id === first.id,
    )
    if (element !== undefined) this.openPopover(first.id, element)
  }

  private clearSelection(): void {
    this.selection = null
    this.selectionBar.hidden = true
    const selection = this.root.ownerDocument.getSelection()
    selection?.removeAllRanges()
  }

  /** Draw the stored highlights on their pages. */
  private paintHighlights(): void {
    for (const view of this.views) this.paintViewHighlights(view)
  }

  /** Draw the stored highlights on one page. */
  private paintViewHighlights(view: PageView): void {
    view.highlightLayer.textContent = ''
    for (const highlight of this.highlights) {
      if (highlight.page !== view.number) continue
      for (const rect of highlight.rects) {
        const element = document.createElement('div')
        element.className = 'flow-pdf-highlight'
        element.dataset.id = highlight.id
        element.dataset.color = highlight.color
        element.style.left = `${rect.x * 100}%`
        element.style.top = `${rect.y * 100}%`
        element.style.width = `${rect.w * 100}%`
        element.style.height = `${rect.h * 100}%`
        element.title = highlight.note ?? highlight.text
        view.highlightLayer.appendChild(element)
      }
    }
  }

  /** Bring a highlight into view, flash it and move focus to its text. */
  focusHighlight(id: string): void {
    const highlight = this.highlights.find((entry) => entry.id === id)
    if (highlight === undefined) return
    const view = this.views.find((entry) => entry.number === highlight.page)
    if (view === undefined) return
    const first = highlight.rects[0]
    if (first === undefined) return
    const targetTop = view.wrapper.offsetTop + first.y * view.height - this.scroll.clientHeight / 3
    this.scroll.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' })
    let focused: HTMLElement | null = null
    for (const element of Array.from(view.highlightLayer.querySelectorAll<HTMLElement>('.flow-pdf-highlight'))) {
      if (element.dataset.id !== id) continue
      focused ??= element
      element.classList.add('flow-pdf-highlight-flash')
      window.setTimeout(() => element.classList.remove('flow-pdf-highlight-flash'), 900)
    }
    if (focused !== null) {
      focused.tabIndex = -1
      focused.focus({ preventScroll: true })
    }
  }

  /** Save a note on one highlight (an empty note removes it). */
  private setNote(id: string, note: string): void {
    const trimmed = note.trim()
    const current = this.highlights.find((highlight) => highlight.id === id)?.note ?? ''
    if (current === trimmed) return
    this.highlights = normalizePdfHighlights(
      this.highlights.map((highlight) => {
        if (highlight.id !== id) return highlight
        const next: PdfHighlight = { ...highlight }
        if (trimmed === '') delete next.note
        else next.note = trimmed
        return next
      }),
    )
    this.paintHighlights()
    this.options.onChange?.()
  }

  /** A click on a highlight opens its small menu (notes come next). */
  private readonly handleDocumentPointerDown = (event: PointerEvent): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    const element = target.closest<HTMLElement>('.flow-pdf-highlight')
    if (element === null || !this.root.contains(element)) {
      if (this.popover !== null && !this.popover.contains(target)) this.closePopover()
      return
    }
    const id = element.dataset.id
    if (id === undefined) return
    event.preventDefault()
    this.openPopover(id, element)
  }

  private openPopover(id: string, element: HTMLElement): void {
    this.closePopover()
    const highlight = this.highlights.find((entry) => entry.id === id)
    if (highlight === undefined || this.options.readOnly === true) return
    const popover = document.createElement('div')
    popover.className = 'flow-pdf-highlight-popover'
    popover.dataset.id = id
    const quote = document.createElement('p')
    quote.className = 'flow-pdf-highlight-quote'
    quote.textContent = highlight.text

    // The comment belongs to the highlight: it saves on blur and on Save.
    const noteInput = document.createElement('textarea')
    noteInput.className = 'flow-pdf-note-input'
    noteInput.rows = 3
    noteInput.placeholder = 'Add a comment…'
    noteInput.setAttribute('aria-label', 'Comment on this highlight')
    noteInput.value = highlight.note ?? ''
    const saveNote = (): void => this.setNote(id, noteInput.value)
    noteInput.addEventListener('keydown', (event) => {
      // Keep the editor's shortcuts out of the field.
      event.stopPropagation()
      if (event.key === 'Escape') {
        event.preventDefault()
        saveNote()
        this.closePopover()
      }
    })
    noteInput.addEventListener('blur', saveNote)

    const actions = document.createElement('div')
    actions.className = 'flow-pdf-highlight-actions'
    const save = document.createElement('button')
    save.type = 'button'
    save.className = 'flow-pdf-icon-button flow-pdf-icon-button-accent flow-pdf-highlight-save'
    save.innerHTML = pdfIcon('check')
    save.title = 'Save comment'
    save.setAttribute('aria-label', 'Save comment')
    save.addEventListener('click', () => {
      saveNote()
      this.closePopover()
    })
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'flow-pdf-icon-button flow-pdf-icon-button-danger flow-pdf-highlight-delete'
    remove.innerHTML = pdfIcon('trash')
    remove.title = 'Delete highlight'
    remove.setAttribute('aria-label', 'Delete highlight')
    remove.addEventListener('click', () => {
      this.highlights = this.highlights.filter((entry) => entry.id !== id)
      this.closePopover()
      this.paintHighlights()
      this.options.onChange?.()
    })
    actions.append(save, remove)
    popover.append(quote, noteInput, actions)
    element.parentElement?.appendChild(popover)
    popover.style.left = element.style.left
    popover.style.top = `calc(${element.style.top} + ${element.style.height} + 4px)`
    this.popover = popover
    noteInput.focus({ preventScroll: true })
  }

  private closePopover(): void {
    this.popover?.remove()
    this.popover = null
  }

  // -------------------------------------------------------------------------
  // Height
  // -------------------------------------------------------------------------

  private handleGripKey(event: KeyboardEvent): void {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    event.stopPropagation()
    const step = event.shiftKey ? 80 : 24
    this.setHeight(this.height + (event.key === 'ArrowDown' ? step : -step))
    this.options.onChange?.()
  }

  private startHeightDrag(event: PointerEvent): void {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const startY = event.clientY
    const startHeight = this.height
    const ownerDocument = this.root.ownerDocument
    let moved = false

    const onMove = (moveEvent: PointerEvent): void => {
      moved = true
      this.setHeight(startHeight + moveEvent.clientY - startY)
    }
    const onEnd = (): void => {
      ownerDocument.removeEventListener('pointermove', onMove)
      ownerDocument.removeEventListener('pointerup', onEnd)
      ownerDocument.removeEventListener('pointercancel', onEnd)
      this.detachDrag = null
      if (moved) this.options.onChange?.()
    }
    this.detachDrag = onEnd
    ownerDocument.addEventListener('pointermove', onMove)
    ownerDocument.addEventListener('pointerup', onEnd)
    ownerDocument.addEventListener('pointercancel', onEnd)
  }

  /** The reader height a block starts with. */
  static readonly DEFAULT_HEIGHT = PDF_DEFAULT_HEIGHT

  /** Highest zoom the reader allows. */
  static readonly MAX_ZOOM = PDF_MAX_ZOOM

  /** Lowest zoom the reader allows. */
  static readonly MIN_ZOOM = PDF_MIN_ZOOM
}
