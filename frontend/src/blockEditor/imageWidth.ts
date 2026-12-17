/**
 * Image width, shared by the resize tune and both markdown codecs.
 *
 * The image tool stores whatever size the file has; a resized image keeps its
 * width in the `flowImageSize` tune:
 * `tunes.flowImageSize = { width, align }` (width a percentage of the image
 * column with `0` = the file's natural size; align one of `left` (default),
 * `center`, `full`). Markdown's `![alt](url)` has neither, so both codecs
 * carry them on comment lines before the image — the same convention block
 * indentation uses:
 *
 *     <!-- flow-image-width: 60 -->
 *     <!-- flow-image-align: center -->
 *     ![alt](url)
 *
 * The comments render as nothing and are consumed on parse, so an
 * export → import round trip keeps the layout. `left` and natural size write
 * no marker.
 */

/** Tune channel the width and alignment are stored in (see `ImageResizeTune`). */
export const IMAGE_WIDTH_TUNE = 'flowImageSize'

/** How a resized image sits in its column. `left` is the default. */
export type ImageAlign = 'left' | 'center' | 'full'

/** Narrowest an image can be, as a percentage of the image column. */
export const MIN_IMAGE_WIDTH = 15
/** Full column width; `0` is reserved for "natural size". */
export const MAX_IMAGE_WIDTH = 100

const WIDTH_MARKER = /^<!--\s*flow-image-width:\s*(\d+)\s*-->$/
const ALIGN_MARKER = /^<!--\s*flow-image-align:\s*(left|center|full)\s*-->$/

/** Clamp a stored or dragged width: `0` = natural size, else 15–100%. */
export function normalizeImageWidth(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
  if (!Number.isFinite(numeric)) return 0
  const rounded = Math.round(numeric)
  if (rounded <= 0) return 0
  return Math.min(MAX_IMAGE_WIDTH, Math.max(MIN_IMAGE_WIDTH, rounded))
}

/** The width an image block carries (0 for other block types or no width). */
export function imageWidthLevel(block: { type?: string; tunes?: Record<string, unknown> } | null | undefined): number {
  if (block?.type !== 'image') return 0
  const tune = block.tunes?.[IMAGE_WIDTH_TUNE]
  const width = tune !== null && typeof tune === 'object'
    ? (tune as { width?: unknown }).width
    : undefined
  return normalizeImageWidth(width)
}

/** The marker line that travels with a resized image in markdown. */
export function imageWidthMarker(width: number): string {
  return `<!-- flow-image-width: ${normalizeImageWidth(width)} -->`
}

/** The width a markdown line declares, or null when the line is not a marker. */
export function parseImageWidthMarker(text: string | null | undefined): number | null {
  const match = WIDTH_MARKER.exec((text ?? '').trim())
  if (match === null) return null
  return normalizeImageWidth(match[1])
}

/** `block` carrying `width` in its image-size tune (an untouched copy at 0). */
export function withImageWidth<T extends { tunes?: Record<string, unknown> }>(block: T, width: number): T {
  const normalized = normalizeImageWidth(width)
  if (normalized === 0) return block
  return withImageTune(block, { width: normalized })
}

function imageTune(block: { tunes?: Record<string, unknown> } | null | undefined): Record<string, unknown> {
  const tune = block?.tunes?.[IMAGE_WIDTH_TUNE]
  return tune !== null && typeof tune === 'object' ? (tune as Record<string, unknown>) : {}
}

function withImageTune<T extends { tunes?: Record<string, unknown> }>(block: T, patch: Record<string, unknown>): T {
  const tunes = { ...(block.tunes ?? {}) }
  tunes[IMAGE_WIDTH_TUNE] = { ...imageTune(block), ...patch }
  return { ...block, tunes }
}

/** Clamp an alignment value; anything unknown falls back to `left`. */
export function normalizeImageAlign(value: unknown): ImageAlign {
  return value === 'center' || value === 'full' ? value : 'left'
}

/** The alignment an image block carries (`left` for other blocks or none). */
export function imageAlignLevel(block: { type?: string; tunes?: Record<string, unknown> } | null | undefined): ImageAlign {
  if (block?.type !== 'image') return 'left'
  return normalizeImageAlign(imageTune(block).align)
}

/** The marker line that travels with a centered or full-width image. */
export function imageAlignMarker(align: ImageAlign): string {
  return `<!-- flow-image-align: ${normalizeImageAlign(align)} -->`
}

/** The alignment a markdown line declares, or null when it is not a marker. */
export function parseImageAlignMarker(text: string | null | undefined): ImageAlign | null {
  const match = ALIGN_MARKER.exec((text ?? '').trim())
  if (match === null) return null
  return normalizeImageAlign(match[1])
}

/** `block` carrying `align` in its image tune (an untouched copy for `left`). */
export function withImageAlign<T extends { tunes?: Record<string, unknown> }>(block: T, align: ImageAlign): T {
  const normalized = normalizeImageAlign(align)
  if (normalized === 'left') return block
  return withImageTune(block, { align: normalized })
}

// ---------------------------------------------------------------------------
// A picture inside a block's own text (an image in a list item's content)
// ---------------------------------------------------------------------------
//
// Such a picture has no block and no tune: the width lives on the `<img>`
// itself, as a percentage of the item's text column. Markdown's `![alt](url)`
// has no width either, so a resized inline picture travels as raw inline HTML
// with a `style` that holds nothing but the width:
//
//     <img src="/a.png" alt="pic" style="width: 40%">
//
// An unchanged picture keeps the markdown form.

/** The width a picture's inline `style` declares (0 when it declares none). */
export function parseInlineImageWidth(style: string | null | undefined): number {
  const match = /(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)\s*%/.exec(style ?? '')
  return match === null ? 0 : normalizeImageWidth(match[1])
}

/** Escape an attribute value for the inline HTML the codec writes. */
function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Read back an attribute value escaped by {@link escapeAttribute}. */
function decodeAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/** The inline HTML form of a picture, with its width when it has one. */
export function inlineImageHTML(src: string, alt: string, width: number): string {
  const level = normalizeImageWidth(width)
  const attributes = `src="${escapeAttribute(src)}" alt="${escapeAttribute(alt)}"`
  return level === 0 ? `<img ${attributes}>` : `<img ${attributes} style="width: ${level}%">`
}

/**
 * Canonical inline HTML for a raw `<img …>` tag, or null when the tag is not
 * the codec's own resized picture (an unknown attribute, another style, no
 * width). Null keeps the tag literal text, as before.
 */
export function parseInlineImageTag(attributes: string): string | null {
  const pattern = /([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  const matches = [...attributes.matchAll(pattern)]
  if (matches.length === 0) return null
  if (attributes.replace(pattern, '').trim() !== '') return null

  const values: Record<string, string> = {}
  for (const match of matches) {
    const name = match[1].toLowerCase()
    if (name !== 'src' && name !== 'alt' && name !== 'style') return null
    values[name] = decodeAttribute(match[2] ?? match[3] ?? '')
  }

  const src = values.src
  if (src === undefined || src === '') return null
  const width = parseInlineImageWidth(values.style)
  if (width === 0) return null
  return inlineImageHTML(src, values.alt ?? '', width)
}
