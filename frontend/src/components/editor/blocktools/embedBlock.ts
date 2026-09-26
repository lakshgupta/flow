/**
 * Choose the block a dropped or pasted file becomes.
 *
 * Images keep flowing through Editor.js's own drop handling (the image tool
 * declares the `image/*` paste config), but nothing claims a PDF or any other
 * document type, so a drop used to vanish. The Flow spreadsheet of "what is
 * this file" lives here rather than in the editor: PDFs get the reader block,
 * everything else an attachment card, and both round-trip through markdown.
 */

export interface EmbedFileLike {
  name: string
  type?: string
}

export interface PDFEmbedBlock {
  type: 'pdf'
  data: { url: string; name: string }
}

export interface AttachmentEmbedBlock {
  type: 'attachment'
  data: { file: { url: string; name: string; extension?: string; size?: number } }
}

export type EmbedBlock = PDFEmbedBlock | AttachmentEmbedBlock

/** The lowercased extension of a file name, without the dot. */
export function extensionOf(name: string): string {
  const clean = (name.split(/[?#]/)[0] ?? '').split('/').pop() ?? ''
  const dot = clean.lastIndexOf('.')
  return dot > 0 ? clean.slice(dot + 1).toLowerCase() : ''
}

/** True for a PDF by MIME type or by name, whichever is available. */
export function isPDFFile(file: EmbedFileLike): boolean {
  return file.type === 'application/pdf' || extensionOf(file.name) === 'pdf'
}

/**
 * The data an `image` block needs. `@editorjs/image` renders only from
 * `file.url`, so inserting `{ url }` leaves the block showing its empty
 * "Select an Image" state; every programmatic insert uses this shape.
 */
export function imageBlockData(url: string): { file: { url: string } } {
  return { file: { url } }
}

/**
 * The block for a file that has just been uploaded. `url` is the stored asset
 * URL, so the block survives a reload without re-uploading.
 */
export function embedBlockForFile(file: EmbedFileLike, url: string, size?: number): EmbedBlock {
  if (isPDFFile(file)) {
    return { type: 'pdf', data: { url, name: file.name } }
  }
  const extension = extensionOf(file.name)
  return {
    type: 'attachment',
    data: {
      file: {
        url,
        name: file.name,
        ...(extension === '' ? {} : { extension }),
        ...(size === undefined ? {} : { size }),
      },
    },
  }
}
