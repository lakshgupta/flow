/**
 * File attachment block tool.
 *
 * A thin adapter over `@editorjs/attaches` (the official tool, chosen for its
 * finished card UI) that does the two things Flow needs on top of it:
 *
 * 1. Routes uploads through the workspace uploader so a file dropped into a
 *    note lands beside that document instead of in a global bucket.
 * 2. Normalizes the stored `file` object. The markdown codec can only express
 *    url and name in a link, so a block parsed from `[report](/api/files?…)`
 *    arrives without `extension` — and the icon and preview state the base tool
 *    derives from it would otherwise be blank. `normalizeAttachmentFile`
 *    backfills it from the URL path.
 */

import AttachesTool from '@editorjs/attaches'
import type { BlockToolConstructorOptions } from '@editorjs/editorjs'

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
  constructor(options: BlockToolConstructorOptions) {
    const config = (options.config ?? {}) as FlowAttachmentConfig
    const upload = config.upload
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
      data: normalizeAttachmentData(options.data as Partial<FlowAttachmentData> | undefined) as never,
    })
  }
}
