/**
 * PDF reader annotations, shared by the block, the reader and both codecs.
 *
 * A `pdf` block stores the file it shows plus the reader's own state:
 *
 *     { url, name, zoom?, height?, highlights? }
 *
 * `zoom` is a percentage of the page's own size (`0`/absent = fit the column),
 * `height` is the reader's height in pixels, and a highlight is a set of
 * rectangles as fractions of its page (0–1), so it stays on its text at any
 * zoom or window size.
 *
 * Markdown has one link for a PDF and no room for any of that, so the state
 * travels on a marker line before the link, like the image width and indent
 * markers do:
 *
 *     <!-- flow-pdf: {"zoom":125,"height":520,"highlights":[…]}} -->
 *     [report.pdf](/api/files?path=report.pdf)
 *
 * Both codecs consume the line on parse and emit it on serialize, so
 * `flow export` → `flow import` keeps the reader state. A block with default
 * zoom, default height and no highlights writes no marker. The Go codec
 * mirrors this file in `internal/blockjson/pdfannotations.go`.
 */

/** Tune channel name kept for readers that expect a tune-style key. */
export const PDF_ANNOTATIONS_MARKER = 'flow-pdf'

/** Narrowest zoom, as a percentage of the page's own size. */
export const PDF_MIN_ZOOM = 50
/** Widest zoom, as a percentage of the page's own size. */
export const PDF_MAX_ZOOM = 400
/** One zoom step for the buttons and the keyboard. */
export const PDF_ZOOM_STEP = 25

/** Reader height bounds in pixels, and the height a block starts with. */
export const PDF_MIN_HEIGHT = 240
export const PDF_MAX_HEIGHT = 1200
export const PDF_DEFAULT_HEIGHT = 520

/** With one of these the block still fits the column. */
export const PDF_FIT_WIDTH = 0

/** The highlighter's colours, painted through `--flow-highlight-*` tokens. */
export type PdfHighlightColor = 'amber' | 'green' | 'blue'
export const PDF_HIGHLIGHT_COLORS: readonly PdfHighlightColor[] = ['amber', 'green', 'blue']

/** One line of highlighted text, as a fraction of its page. */
export interface PdfRect {
  x: number
  y: number
  w: number
  h: number
}

export interface PdfHighlight {
  id: string
  /** 1-based page number. */
  page: number
  color: PdfHighlightColor
  rects: PdfRect[]
  /** The highlighted words, shown in the notes list. */
  text: string
  /** A note attached to the highlight (phase 2). */
  note?: string
}

/** What a marker line carries. */
export interface PdfAnnotations {
  zoom: number
  height: number
  highlights: PdfHighlight[]
}

const MARKER_PATTERN = /^<!--\s*flow-pdf:\s*(\{[\s\S]*\})\s*-->$/

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function numeric(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
  return Number.isFinite(parsed) ? parsed : Number.NaN
}

/** Zoom as a percentage; `0` means "fit the column". */
export function normalizePdfZoom(value: unknown): number {
  const parsed = numeric(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return PDF_FIT_WIDTH
  return clamp(Math.round(parsed), PDF_MIN_ZOOM, PDF_MAX_ZOOM)
}

/** Reader height in pixels, clamped to its range. */
export function normalizePdfHeight(value: unknown): number {
  const parsed = numeric(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return PDF_DEFAULT_HEIGHT
  return clamp(Math.round(parsed), PDF_MIN_HEIGHT, PDF_MAX_HEIGHT)
}

/** A colour the highlighter owns; anything else falls back to amber. */
export function normalizePdfHighlightColor(value: unknown): PdfHighlightColor {
  return value === 'green' || value === 'blue' ? value : 'amber'
}

/** One rect clamped to its page; null when it has no area. */
export function normalizePdfRect(value: unknown): PdfRect | null {
  if (value === null || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const x = numeric(raw.x)
  const y = numeric(raw.y)
  const w = numeric(raw.w)
  const h = numeric(raw.h)
  if (![x, y, w, h].every((part) => Number.isFinite(part))) return null
  const rect = {
    x: clamp(x, 0, 1),
    y: clamp(y, 0, 1),
    w: clamp(w, 0, 1),
    h: clamp(h, 0, 1),
  }
  if (rect.w <= 0 || rect.h <= 0) return null
  return rect
}

/** A highlight whose page and rects are usable, or null. */
export function normalizePdfHighlight(value: unknown): PdfHighlight | null {
  if (value === null || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const page = numeric(raw.page)
  if (!Number.isFinite(page) || page < 1) return null
  const rects = Array.isArray(raw.rects)
    ? raw.rects.map(normalizePdfRect).filter((rect): rect is PdfRect => rect !== null)
    : []
  if (rects.length === 0) return null
  const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id : newPdfHighlightId()
  const highlight: PdfHighlight = {
    id,
    page: Math.round(page),
    color: normalizePdfHighlightColor(raw.color),
    rects,
    text: typeof raw.text === 'string' ? raw.text : '',
  }
  if (typeof raw.note === 'string' && raw.note.trim() !== '') highlight.note = raw.note
  return highlight
}

/** Every usable highlight, in page order. */
export function normalizePdfHighlights(value: unknown): PdfHighlight[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const highlights: PdfHighlight[] = []
  for (const entry of value) {
    const highlight = normalizePdfHighlight(entry)
    if (highlight === null || seen.has(highlight.id)) continue
    seen.add(highlight.id)
    highlights.push(highlight)
  }
  return highlights.sort((left, right) => left.page - right.page)
}

/** A fresh highlight id (not a document id; only unique inside the block). */
export function newPdfHighlightId(): string {
  return `hl-${Math.random().toString(36).slice(2, 10)}`
}

/** Everything the marker line carries, with the stored values normalised. */
export function pdfAnnotationsFor(data: Record<string, unknown> | null | undefined): PdfAnnotations {
  return {
    zoom: normalizePdfZoom(data?.zoom),
    height: normalizePdfHeight(data?.height),
    highlights: normalizePdfHighlights(data?.highlights),
  }
}

/** True when the block carries anything the marker line has to say. */
export function hasPdfAnnotations(data: Record<string, unknown> | null | undefined): boolean {
  const annotations = pdfAnnotationsFor(data)
  return (
    annotations.zoom > 0 ||
    annotations.height !== PDF_DEFAULT_HEIGHT ||
    annotations.highlights.length > 0
  )
}

/**
 * One highlight as the marker writes it: keys in alphabetical order, rects as
 * `h, w, x, y`, so the Go codec (whose maps marshal sorted) emits the same
 * bytes for the same block.
 */
function markerHighlight(highlight: PdfHighlight): Record<string, unknown> {
  return {
    color: highlight.color,
    id: highlight.id,
    ...(highlight.note === undefined ? {} : { note: highlight.note }),
    page: highlight.page,
    rects: highlight.rects.map((rect) => ({ h: rect.h, w: rect.w, x: rect.x, y: rect.y })),
    text: highlight.text,
  }
}

/** The marker line for a block, or null when it carries nothing. */
export function pdfAnnotationsMarker(data: Record<string, unknown> | null | undefined): string | null {
  if (!hasPdfAnnotations(data)) return null
  const annotations = pdfAnnotationsFor(data)
  const payload: Record<string, unknown> = {}
  if (annotations.height !== PDF_DEFAULT_HEIGHT) payload.height = annotations.height
  if (annotations.highlights.length > 0) payload.highlights = annotations.highlights.map(markerHighlight)
  if (annotations.zoom > 0) payload.zoom = annotations.zoom
  return `<!-- ${PDF_ANNOTATIONS_MARKER}: ${JSON.stringify(payload)} -->`
}

/** `block` carrying the reader state a marker line declared. */
export function withPdfAnnotations<T extends { type?: string; data?: Record<string, unknown> }>(
  block: T,
  annotations: PdfAnnotations,
): T {
  if (block.type !== 'pdf') return block
  const data: Record<string, unknown> = { ...(block.data ?? {}) }
  if (annotations.height !== PDF_DEFAULT_HEIGHT) data.height = annotations.height
  if (annotations.highlights.length > 0) data.highlights = annotations.highlights
  if (annotations.zoom > 0) data.zoom = annotations.zoom
  return { ...block, data }
}

/** The state a marker line declares, or null when the line is not a marker. */
export function parsePdfAnnotationsMarker(text: string | null | undefined): PdfAnnotations | null {
  const match = MARKER_PATTERN.exec((text ?? '').trim())
  if (match === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(match[1])
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object') return null
  return pdfAnnotationsFor(parsed as Record<string, unknown>)
}
