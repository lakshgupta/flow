/**
 * File attachment block tool.
 *
 * A thin adapter over `@editorjs/attaches` (the official tool, chosen for its
 * finished card UI) that does the things Flow needs on top of it:
 *
 * 1. Routes uploads through the workspace uploader so a file dropped into a
 *    note lands beside that document instead of in a global bucket.
 * 2. Turns a PDF upload into a `pdf` block so the reader opens it, instead of
 *    leaving it as an attachment card with no viewer.
 * 3. Makes the download control an explicit download link for every
 *    attachment, including cards that came from markdown.
 * 4. Normalizes the stored `file` object. The markdown codec can only express
 *    url and name in a link, so a block parsed from `[report](/api/files?…)`
 *    arrives without `extension` — and the icon and preview state the base tool
 *    derives from it would otherwise be blank. `normalizeAttachmentFile`
 *    backfills it from the URL path.
 */

import AttachesTool from '@editorjs/attaches'
import type { API, BlockAPI, BlockToolConstructorOptions } from '@editorjs/editorjs'

import { isPDFFile } from './embedBlock'

export interface FlowAttachmentFile {
  url: string
  name: string
  extension?: string
  size?: number
  [field: string]: unknown
}

export interface FlowAttachmentData {
  file: FlowAttachmentFile
  title?: string
}

export interface FlowAttachmentConfig {
  /** Uploads a chosen file and resolves with the asset URL. */
  upload?: (file: File) => Promise<string>
}

/**
 * The file name and lowercased extension of an asset URL. Both the direct URL
 * form (`/files/report.pdf`) and the `/api/files?path=…` form are understood,
 * and a document-local path is decoded so a percent-encoded name reads back.
 */
export function fileNameAndExtension(url: string): { name: string; extension: string } {
  const rawPath = url.split('path=')[1]?.split('&')[0] ?? url
  let decoded = rawPath
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    // Keep the raw value when it is not valid percent-encoding.
  }
  const clean = decoded.split(/[?#]/)[0] ?? ''
  const name = clean.split('/').pop() ?? ''
  const dot = name.lastIndexOf('.')
  return { name, extension: dot > 0 ? name.slice(dot + 1).toLowerCase() : '' }
}

/**
 * Fill in the fields a `file` object needs to render. Idempotent: stored data
 * that already carries a name and extension is returned unchanged, so a
 * round-trip through the editor does not rewrite the block.
 */
export function normalizeAttachmentFile(file: Partial<FlowAttachmentFile> | undefined): FlowAttachmentFile {
  const url = typeof file?.url === 'string' ? file.url : ''
  const storedName = typeof file?.name === 'string' ? file.name.trim() : ''
  const fromUrl = fileNameAndExtension(url)
  const extension =
    typeof file?.extension === 'string' && file.extension !== '' ? file.extension : fromUrl.extension
  const name = storedName !== '' ? storedName : fromUrl.name || url
  return {
    ...file,
    url,
    name,
    ...(extension !== '' ? { extension } : {}),
  }
}

/**
 * The file data the attachment card displays for a stored block.
 *
 * The official tool shows `title` and never the file name, but markdown can
 * only carry a link label — so a block parsed from `[Design spec](…)` arrives
 * with no title and would render as an empty card. Fall back to the file name,
 * which is what the link label described.
 */
export function normalizeAttachmentData(data: Partial<FlowAttachmentData> | undefined): FlowAttachmentData {
  const file = normalizeAttachmentFile(data?.file)
  const title = typeof data?.title === 'string' ? data.title.trim() : ''
  return { file, title: title !== '' ? title : file.name }
}

export class FlowAttachment extends AttachesTool {
  private readonly flowApi: API
  private readonly flowBlock?: BlockAPI
  private pendingPdf: { url: string; name: string } | null = null

  constructor(options: BlockToolConstructorOptions) {
    const config = (options.config ?? {}) as FlowAttachmentConfig
    const upload = config.upload
    let tool: FlowAttachment | null = null
    super({
      ...options,
      config: {
        ...config,
        ...(upload === undefined
          ? {}
          : {
              uploader: {
                async uploadByFile(file: File) {
                  const url = await upload(file)
                  // A PDF is a document to read, not a card to store: remember
                  // it so `onUpload` can replace this block with a `pdf` block
                  // once the upload has finished.
                  if (isPDFFile(file) && tool !== null) {
                    tool.pendingPdf = { url, name: file.name }
                  }
                  // `title` is the card's visible label (the tool shows the
                  // title, not the file name), so seed it with the file name.
                  return {
                    success: 1,
                    file: { ...normalizeAttachmentFile({ url, name: file.name }), title: file.name },
                  }
                },
              },
            }),
      },
      data: attachmentToolData(options.data as Partial<FlowAttachmentData> | undefined) as never,
    })
    tool = this
    this.flowApi = options.api
    this.flowBlock = options.block
  }

  render(): HTMLElement {
    this.pendingPdf = null
    const holder = super.render()
    holder.dataset.flowAttachmentUrl = this.data.file.url ?? ''
    this.decorateDownload()
    return holder
  }

  onUpload(response: { success?: number; file?: Record<string, unknown> }): void {
    const pdf = this.pendingPdf
    this.pendingPdf = null
    if (pdf !== null && this.replaceWithPdfBlock(pdf.url, pdf.name)) return
    super.onUpload(response)
    this.decorateDownload()
  }

  /** Make the card's arrow an explicit download for the file it belongs to. */
  private decorateDownload(): void {
    const wrapper = this.nodes?.wrapper
    if (wrapper === null || wrapper === undefined) return
    const holder = wrapper.closest<HTMLElement>('[data-flow-attachment-url]') ?? wrapper
    holder.dataset.flowAttachmentUrl = this.data.file.url ?? ''
    const anchor = wrapper.querySelector<HTMLAnchorElement>('.cdx-attaches__download-button')
    if (anchor === null) return
    const title = this.nodes.title?.textContent?.trim() ?? ''
    const name = title !== '' ? title : this.data.file.name?.trim() || this.data.file.url || 'file'
    anchor.setAttribute('download', name)
    anchor.setAttribute('aria-label', `Download ${name}`)
    anchor.title = `Download ${name}`
    anchor.rel = 'noopener'
    // The base tool opens the URL in a new tab; `download` keeps the file on
    // disk in the browser, and this title gives the icon its accessible name.
    if (anchor.textContent?.trim() === '') {
      anchor.dataset.flowDownload = 'true'
    }
  }

  /** Swap this attachment block for a reader block at the same position. */
  private replaceWithPdfBlock(url: string, name: string): boolean {
    const block = this.flowBlock
    if (block === undefined) return false
    const index = this.flowApi.blocks.getBlockIndex(block.id)
    if (index < 0) return false
    try {
      const inserted = this.flowApi.blocks.insert(
        'pdf',
        { url, name },
        undefined,
        index,
        true,
        true,
      )
      inserted.dispatchChange()
      return true
    } catch {
      return false
    }
  }
}

/**
 * The data to hand the attaches tool.
 *
 * The tool draws its "Select file to upload" button only when `pluginHasData()`
 * is false, and that test looks for *defined* file values. Normalising an empty
 * block fills in `url: ''` and `name: ''`, which makes it look like a block with
 * a file: a new attachment card then had no upload control at all. Keep the
 * empty shape empty so the button renders.
 */
export function attachmentToolData(data: Partial<FlowAttachmentData> | undefined): FlowAttachmentData {
  const normalized = normalizeAttachmentData(data)
  if (normalized.file.url === '') return { title: '', file: {} } as FlowAttachmentData
  return normalized
}
