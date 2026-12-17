/**
 * Inline PDF reader block tool.
 *
 * Stores `{ url, name, zoom?, height?, highlights? }` — the markdown codec maps
 * a paragraph whose only child is a `.pdf` link to this shape — so a PDF
 * reference round-trips to `[name](/api/files?path=….pdf)` and an existing note
 * full of PDF links renders as a reader instead of a bare anchor.
 *
 * The reader itself is `components/editor/pdf/PdfReader`: it draws the pages
 * with pdf.js, so text can be selected and highlighted, and it
 * reports its zoom, height and highlights back, which this tool saves with the
 * block. Everything outside the reader — the name and icon buttons for the
 * reader, panel and download — is a plain header that always renders.
 *
 * Both the reader and the file are lazy: the header card (name, open-in-panel,
 * download) always renders, but pdf.js and the file are only loaded once the
 * reader expands the block. A document that references twenty PDFs must not
 * load twenty of them on open.
 */

import type { API, BlockAPI, BlockTool, BlockToolData } from '@editorjs/editorjs'

import {
  normalizePdfHeight,
  normalizePdfHighlights,
  normalizePdfZoom,
  PDF_DEFAULT_HEIGHT,
  type PdfHighlight,
} from '../../../blockEditor/pdfAnnotations'
import { pdfIcon, type PdfIconName } from '../pdf/PdfIcons'
import { PdfReader } from '../pdf/PdfReader'
import { getPdfHighlights, setPdfHighlights, subscribePdfHighlights } from '../../../lib/pdfHighlightStore'
import { getPdfZoom, setPdfZoom } from '../../../lib/pdfZoomStore'

/** Viewer parameters shared with the right-rail thread panel, so both surfaces
 *  open a PDF the same way. */
export const PDF_VIEWER_PARAMS = '#page=1&view=FitH'

export interface FlowPDFData extends BlockToolData {
  url: string
  name: string
  /** Zoom percentage of the page's own size; `0`/absent fits the column. */
  zoom?: number
  /** Reader height in pixels; absent uses the default height. */
  height?: number
  highlights?: PdfHighlight[]
}

export interface FlowPDFConfig {
  /** Opens the PDF in the right-rail thread panel (the existing viewer). */
  openInPanel?: (url: string, name: string) => void
  /** Uploads a chosen file and resolves with its `/api/files` URL. */
  upload?: (file: File) => Promise<string>
}

/** The label to show for a PDF: the stored name, else the file name in the URL. */
export function pdfDisplayName(data: FlowPDFData): string {
  const name = (data.name ?? '').trim()
  if (name !== '') return name
  const rawPath = data.url.split('path=')[1]?.split('&')[0]
  if (rawPath === undefined || rawPath === '') return 'PDF document'
  try {
    const decoded = decodeURIComponent(rawPath)
    const segments = decoded.split('/')
    return segments[segments.length - 1] || 'PDF document'
  } catch {
    return 'PDF document'
  }
}

export class FlowPDF implements BlockTool {
  private api: API
  private block?: BlockAPI
  private data: FlowPDFData
  private readOnly: boolean
  private config: FlowPDFConfig
  /** Whether the inline reader is expanded. Session state only: an expanded
   *  reader is a viewing choice, not document content. */
  private expanded = false
  private reader: PdfReader | null = null
  private holder: HTMLElement | null = null
  private body: HTMLElement | null = null
  private pageCount = 0
  private error: string | null = null
  /** A chosen file is uploading: the empty state shows its name and blocks a
   *  second choice until the URL arrives. */
  private uploading: string | null = null
  private uploadError: string | null = null
  private readerOpened: Promise<void> | null = null
  private unsubscribeHighlights: (() => void) | null = null

  static get toolbox() {
    return {
      title: 'PDF',
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>',
    }
  }

  static get isReadOnlySupported() {
    return true
  }

  constructor({
    data,
    api,
    readOnly,
    config,
    block,
  }: {
    data?: Partial<FlowPDFData>
    api: API
    readOnly?: boolean
    config?: FlowPDFConfig
    block?: BlockAPI
  }) {
    this.api = api
    this.block = block
    this.readOnly = readOnly === true
    this.config = config ?? {}
    this.data = {
      url: data?.url ?? '',
      name: data?.name ?? '',
      zoom: normalizePdfZoom(data?.zoom),
      height: normalizePdfHeight(data?.height),
      highlights: normalizePdfHighlights(data?.highlights),
    }
  }

  render(): HTMLElement {
    const holder = document.createElement('div')
    holder.classList.add('flow-pdf-block')
    this.holder = holder
    holder.addEventListener('flow:pdf-focus-highlight', this.handleFocusHighlight)
    this.bindDrop(holder)
    this.renderContent()
    return holder
  }

  /** Reveal a highlight requested by the index or content tree. */
  private readonly handleFocusHighlight = (event: Event): void => {
    const highlightId = (event as CustomEvent<{ highlightId?: unknown }>).detail?.highlightId
    if (typeof highlightId !== 'string' || highlightId === '') return
    this.revealHighlight(highlightId)
  }

  private revealHighlight(highlightId: string): void {
    if (!this.expanded) {
      this.expanded = true
      this.renderContent()
    }
    const reader = this.reader
    if (reader === null) return
    const opened = this.readerOpened
    if (opened === null) {
      reader.focusHighlight(highlightId)
      return
    }
    void opened.then(() => {
      if (this.reader === reader) reader.focusHighlight(highlightId)
    })
  }

  private seedSharedHighlights(): void {
    if (this.data.url === '') return
    const shared = getPdfHighlights(this.data.url)
    if (shared !== undefined) {
      this.data.highlights = shared
      return
    }
    const highlights = normalizePdfHighlights(this.data.highlights)
    if (highlights.length > 0) setPdfHighlights(this.data.url, highlights)
  }

  /** Keep the block data in step with highlights changed in the panel viewer. */
  private handleSharedHighlights(url: string, next: PdfHighlight[]): void {
    if (this.data.url !== url) return
    const normalized = normalizePdfHighlights(next)
    const currentData = normalizePdfHighlights(this.data.highlights)
    if (JSON.stringify(currentData) !== JSON.stringify(normalized)) {
      this.data.highlights = normalized
      this.block?.dispatchChange()
    }
    // Repaint from the normalized shared list every time. A highlight made in
    // this reader already painted once before onChange, but repainting here
    // gives it the same authoritative path as a panel-created highlight, so a
    // paint lost to a layout or canvas update cannot leave it invisible.
    this.reader?.setHighlights(normalized)
    this.updateHeaderNote()
  }

  /** Draw the header and the empty state or reader into the current holder.
   *  Called again after an upload, because the header's actions differ between
   *  a block with a file and one without. */
  private renderContent(): void {
    const holder = this.holder
    if (holder === null) return
    this.unsubscribeHighlights?.()
    this.unsubscribeHighlights = null
    this.reader?.destroy()
    this.reader = null
    this.readerOpened = null
    holder.textContent = ''
    holder.classList.remove('is-dragging')
    holder.dataset.flowPdfUrl = this.data.url
    this.seedSharedHighlights()
    if (this.data.url !== '' && getPdfZoom(this.data.url) === undefined) {
      setPdfZoom(this.data.url, normalizePdfZoom(this.data.zoom))
    }
    if (this.data.url !== '') {
      const url = this.data.url
      this.unsubscribeHighlights = subscribePdfHighlights(url, (next) => {
        this.handleSharedHighlights(url, next)
      })
    }

    const header = document.createElement('div')
    header.classList.add('flow-pdf-block-header')

    const heading = document.createElement('div')
    heading.classList.add('flow-pdf-block-heading')
    const kind = document.createElement('span')
    kind.classList.add('flow-pdf-block-kind')
    kind.innerHTML = pdfIcon('file')
    const label = document.createElement('span')
    label.classList.add('flow-pdf-block-name')
    label.textContent = pdfDisplayName(this.data)
    heading.append(kind, label)
    header.appendChild(heading)

    const actions = document.createElement('div')
    actions.classList.add('flow-pdf-block-actions')

    if (this.data.url !== '') {
      const toggle = this.buildIconButton(
        'flow-pdf-block-toggle',
        this.expanded ? 'eyeOff' : 'eye',
        this.expanded ? 'Hide reader' : 'Read here',
        () => {
          this.expanded = !this.expanded
          const nextLabel = this.expanded ? 'Hide reader' : 'Read here'
          toggle.innerHTML = pdfIcon(this.expanded ? 'eyeOff' : 'eye')
          toggle.title = nextLabel
          toggle.setAttribute('aria-label', nextLabel)
          toggle.setAttribute('aria-expanded', this.expanded ? 'true' : 'false')
          this.renderReader()
        },
      )
      toggle.setAttribute('aria-expanded', this.expanded ? 'true' : 'false')
      actions.appendChild(toggle)

      actions.appendChild(
        this.buildIconButton('flow-pdf-block-open', 'panel', 'Open in panel', () => {
          this.openInPanel()
        }),
      )
      actions.appendChild(this.buildDownloadLink())
    } else if (!this.readOnly) {
      actions.appendChild(this.buildPicker())
    }

    header.appendChild(actions)

    const body = document.createElement('div')
    body.classList.add('flow-pdf-block-reader')
    this.body = body
    this.renderReader()

    holder.append(header, body)
    if (this.data.url === '' && !this.readOnly) holder.appendChild(this.buildEmptyState())
  }

  /** The empty state under the header: where to click, what to drop, and what
   *  happened to the last attempt. The header alone carried a bare file input,
   *  which read as text and gave no clue that a file could be chosen. */
  private buildEmptyState(): HTMLElement {
    const empty = document.createElement('div')
    empty.classList.add('flow-pdf-block-empty')

    if (this.uploading !== null) {
      const status = document.createElement('span')
      status.classList.add('flow-pdf-block-status')
      status.textContent = `Uploading ${this.uploading}…`
      empty.appendChild(status)
      return empty
    }

    const text = document.createElement('span')
    text.textContent = 'Drop a PDF here, or'
    empty.appendChild(text)

    const choose = this.buildIconButton('flow-pdf-block-toggle flow-pdf-block-choose', 'upload', 'Choose a PDF', () => {
      const input = this.holder?.querySelector<HTMLInputElement>('.flow-pdf-block-picker')
      input?.click()
    })
    empty.appendChild(choose)

    if (this.uploadError !== null) {
      const error = document.createElement('span')
      error.classList.add('flow-pdf-block-upload-error')
      error.textContent = this.uploadError
      empty.appendChild(error)
    }

    return empty
  }

  /** Accept a file dropped on the block. Only while the block is empty: a
   *  filled reader leaves the drop to the editor, which makes its own block. */
  private bindDrop(holder: HTMLElement): void {
    holder.addEventListener('dragover', (event) => {
      if (this.readOnly || this.data.url !== '' || this.uploading !== null) return
      if (event.dataTransfer?.types.includes('Files') !== true) return
      event.preventDefault()
      holder.classList.add('is-dragging')
    })
    holder.addEventListener('dragleave', () => {
      holder.classList.remove('is-dragging')
    })
    holder.addEventListener('drop', (event) => {
      holder.classList.remove('is-dragging')
      if (this.readOnly) return
      const file = event.dataTransfer?.files?.[0]
      if (file === undefined || this.uploading !== null) return
      event.preventDefault()
      event.stopPropagation()
      void this.startUpload(file)
    })
  }

  /** Upload a chosen or dropped file and show it in the reader. */
  private async startUpload(file: File): Promise<void> {
    const upload = this.config.upload
    if (upload === undefined) return
    this.uploading = file.name
    this.uploadError = null
    this.renderContent()
    try {
      const url = await upload(file)
      this.data.url = url
      this.data.name = file.name
      // The file is now part of the document, so the writer should see it.
      this.expanded = true
      this.uploading = null
      this.renderContent()
      this.block?.dispatchChange()
    } catch {
      this.uploading = null
      this.uploadError = 'Upload failed. Try again.'
      this.renderContent()
    }
  }

  private updateHeaderNote(): void {
    const name = this.body?.parentElement?.querySelector<HTMLElement>('.flow-pdf-block-name')
    if (name === null || name === undefined) return
    const parts = [pdfDisplayName(this.data)]
    if (this.error !== null) parts.push('could not be read')
    else if (this.expanded && this.pageCount > 0) parts.push(`${this.pageCount} pages`)
    const highlights =
      this.reader?.getHighlights() ?? getPdfHighlights(this.data.url) ?? this.data.highlights ?? []
    if (highlights.length > 0) parts.push(`${highlights.length} highlights`)
    name.textContent = parts.join(' · ')
  }

  /** Open this PDF in the panel with the latest highlights already shared. */
  private openInPanel(): void {
    const highlights =
      getPdfHighlights(this.data.url) ?? this.reader?.getHighlights() ?? this.data.highlights ?? []
    if (this.data.url !== '') {
      setPdfHighlights(this.data.url, highlights)
      setPdfZoom(this.data.url, this.reader?.getZoom() ?? normalizePdfZoom(this.data.zoom))
    }
    this.config.openInPanel?.(this.data.url, pdfDisplayName(this.data))
  }

  /** Create the reader only while expanded, and drop it otherwise. */
  private renderReader(): void {
    const body = this.body
    if (body === null) return
    this.reader?.destroy()
    this.reader = null
    this.readerOpened = null
    body.textContent = ''
    this.error = null
    this.pageCount = 0
    if (!this.expanded || this.data.url === '') {
      this.updateHeaderNote()
      return
    }

    const shared = getPdfHighlights(this.data.url)
    const initialHighlights = shared ?? normalizePdfHighlights(this.data.highlights)
    if (shared === undefined) setPdfHighlights(this.data.url, initialHighlights)
    const url = this.data.url
    const reader = new PdfReader(body, {
      url,
      zoom: this.data.zoom,
      height: this.data.height,
      highlights: initialHighlights,
      readOnly: this.readOnly,
      onChange: () => {
        this.syncReaderState()
        this.block?.dispatchChange()
        this.updateHeaderNote()
      },
      onPageCount: (count) => {
        this.pageCount = count
        this.updateHeaderNote()
      },
      onError: (message) => {
        this.error = message
        body.textContent = ''
        const card = document.createElement('div')
        card.className = 'flow-pdf-error'
        const text = document.createElement('p')
        text.textContent = 'This PDF could not be read here.'
        const actions = document.createElement('div')
        actions.className = 'flow-pdf-block-actions'
        if (this.config.openInPanel !== undefined) {
          actions.appendChild(
            this.buildIconButton('flow-pdf-block-open', 'panel', 'Open in panel', () => {
              this.openInPanel()
            }),
          )
        }
        actions.appendChild(this.buildDownloadLink())
        card.append(text, actions)
        body.appendChild(card)
        this.updateHeaderNote()
      },
    })
    this.reader = reader
    this.readerOpened = reader.open()
    void this.readerOpened
    this.updateHeaderNote()
  }

  /** Drop listeners when the block leaves the document or the editor. */
  removed(): void {
    this.cleanup()
  }

  destroy(): void {
    this.cleanup()
  }

  private cleanup(): void {
    this.unsubscribeHighlights?.()
    this.unsubscribeHighlights = null
    this.reader?.destroy()
    this.reader = null
    this.readerOpened = null
  }

  /** Build one ghost icon button with its label carried by title/aria-label. */
  private buildIconButton(
    className: string,
    icon: PdfIconName,
    label: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `flow-pdf-icon-button ${className}`
    button.innerHTML = pdfIcon(icon)
    button.title = label
    button.setAttribute('aria-label', label)
    button.addEventListener('click', onClick)
    return button
  }

  private buildDownloadLink(): HTMLAnchorElement {
    const name = pdfDisplayName(this.data)
    const download = document.createElement('a')
    download.className = 'flow-pdf-icon-button flow-pdf-block-download'
    download.href = this.data.url
    download.setAttribute('download', name)
    download.innerHTML = pdfIcon('download')
    download.title = `Download ${name}`
    download.setAttribute('aria-label', `Download ${name}`)
    return download
  }

  /** Read the reader's live state back into the block data. */
  private syncReaderState(): void {
    const reader = this.reader
    if (reader === null) {
      const shared = this.data.url !== '' ? getPdfHighlights(this.data.url) : undefined
      if (shared !== undefined) this.data.highlights = shared
      return
    }
    this.data.zoom = reader.getZoom()
    this.data.height = reader.getHeight()
    this.data.highlights = reader.getHighlights()
    if (this.data.url !== '') {
      setPdfHighlights(this.data.url, this.data.highlights)
      setPdfZoom(this.data.url, this.data.zoom)
    }
  }

  /** The hidden file input the empty state's button clicks, plus the drag hint
   *  that the browser's own input cannot give. */
  private buildPicker(): HTMLElement {
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = 'application/pdf,.pdf'
    picker.classList.add('flow-pdf-block-picker')
    picker.setAttribute('aria-label', 'Choose a PDF file')
    picker.addEventListener('click', (event) => {
      // Repeat choices of the same file must still fire `change`.
      if (picker.value !== '') {
        event.preventDefault()
        picker.value = ''
      }
    })
    picker.addEventListener('change', () => {
      const file = picker.files?.[0]
      if (file === undefined) return
      picker.value = ''
      void this.startUpload(file)
    })
    return picker
  }

  save(): FlowPDFData {
    this.syncReaderState()
    const data: FlowPDFData = { url: this.data.url, name: this.data.name }
    const zoom = normalizePdfZoom(this.data.zoom)
    if (zoom > 0) data.zoom = zoom
    const height = normalizePdfHeight(this.data.height)
    if (height !== PDF_DEFAULT_HEIGHT) data.height = height
    const highlights = normalizePdfHighlights(this.data.highlights)
    if (highlights.length > 0) data.highlights = highlights
    return data
  }
}
