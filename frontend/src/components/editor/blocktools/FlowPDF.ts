/**
 * Inline PDF reader block tool.
 *
 * Stores `{ url, name }` — the markdown codec maps a paragraph whose only child
 * is a `.pdf` link to this shape — so a PDF reference round-trips to
 * `[name](/api/files?path=….pdf)` and an existing note full of PDF links renders
 * as a reader instead of a bare anchor.
 *
 * The reader is deliberately lazy: the header card (name, open-in-panel,
 * download) always renders, but the `<embed>` is only created once the reader
 * expands the block. A document that references twenty PDFs must not load
 * twenty of them on open.
 */

import type { API, BlockTool, BlockToolData } from '@editorjs/editorjs'

/** Viewer parameters shared with the right-rail thread panel, so both surfaces
 *  open a PDF the same way. */
export const PDF_VIEWER_PARAMS = '#page=1&view=FitH'

export interface FlowPDFData extends BlockToolData {
  url: string
  name: string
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
  private data: FlowPDFData
  private readOnly: boolean
  private config: FlowPDFConfig
  /** Whether the inline reader is expanded. Session state only: an expanded
   *  reader is a viewing choice, not document content. */
  private expanded = false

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
  }: {
    data?: Partial<FlowPDFData>
    api: API
    readOnly?: boolean
    config?: FlowPDFConfig
  }) {
    this.api = api
    this.readOnly = readOnly === true
    this.config = config ?? {}
    this.data = { url: data?.url ?? '', name: data?.name ?? '' }
  }

  render(): HTMLElement {
    const holder = document.createElement('div')
    holder.classList.add('flow-pdf-block')

    const header = document.createElement('div')
    header.classList.add('flow-pdf-block-header')

    const label = document.createElement('span')
    label.classList.add('flow-pdf-block-name')
    label.textContent = pdfDisplayName(this.data)
    header.appendChild(label)

    const actions = document.createElement('div')
    actions.classList.add('flow-pdf-block-actions')

    if (this.data.url !== '') {
      const toggle = document.createElement('button')
      toggle.type = 'button'
      toggle.classList.add('flow-pdf-block-toggle')
      toggle.textContent = this.expanded ? 'Hide reader' : 'Read here'
      toggle.setAttribute('aria-expanded', this.expanded ? 'true' : 'false')
      toggle.addEventListener('click', () => {
        this.expanded = !this.expanded
        toggle.textContent = this.expanded ? 'Hide reader' : 'Read here'
        toggle.setAttribute('aria-expanded', this.expanded ? 'true' : 'false')
        this.renderReader(body)
      })
      actions.appendChild(toggle)

      const openInPanel = document.createElement('button')
      openInPanel.type = 'button'
      openInPanel.classList.add('flow-pdf-block-open')
      openInPanel.textContent = 'Open in panel'
      openInPanel.addEventListener('click', () => {
        this.config.openInPanel?.(this.data.url, pdfDisplayName(this.data))
      })
      actions.appendChild(openInPanel)

      const download = document.createElement('a')
      download.classList.add('flow-pdf-block-download')
      download.href = this.data.url
      download.setAttribute('download', pdfDisplayName(this.data))
      download.textContent = 'Download'
      actions.appendChild(download)
    } else if (!this.readOnly) {
      actions.appendChild(this.buildPicker())
    }

    header.appendChild(actions)

    const body = document.createElement('div')
    body.classList.add('flow-pdf-block-reader')
    this.renderReader(body)

    holder.appendChild(header)
    holder.appendChild(body)
    return holder
  }

  /** Create the `<embed>` only while expanded, and remove it otherwise. */
  private renderReader(body: HTMLElement): void {
    body.innerHTML = ''
    if (!this.expanded || this.data.url === '') return

    const embed = document.createElement('embed')
    embed.classList.add('flow-pdf-block-embed')
    embed.type = 'application/pdf'
    embed.src = `${this.data.url}${PDF_VIEWER_PARAMS}`
    body.appendChild(embed)
  }

  /** A file input for choosing the PDF this block points at. */
  private buildPicker(): HTMLElement {
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = 'application/pdf,.pdf'
    picker.classList.add('flow-pdf-block-picker')
    picker.addEventListener('change', () => {
      const file = picker.files?.[0]
      if (file === undefined || this.config.upload === undefined) return
      void this.config
        .upload(file)
        .then((url) => {
          this.data.url = url
          this.data.name = file.name
        })
        .catch(() => {
          // The host surfaces upload failures through its own diagnostics.
        })
    })
    return picker
  }

  save(): FlowPDFData {
    return { url: this.data.url, name: this.data.name }
  }
}
