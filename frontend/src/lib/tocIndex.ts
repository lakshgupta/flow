/**
 * Sidebar index entries for a document.
 *
 * Headings keep the same shape as before. Attachment blocks (PDFs and file
 * cards) appear nested one level under the heading they sit under, and each
 * PDF highlight becomes a further-nested entry under its attachment. Highlight
 * text is shortened so a heavily marked PDF does not fill the sidebar.
 */

import type { FlowBlock } from '../blockEditor/markdownCodec'
import { normalizePdfHighlights, type PdfHighlightColor } from '../blockEditor/pdfAnnotations'
import { generateTOC, headingDisplayText, headingIdFromText } from './docUtils'

export interface TOCItem {
  level: number
  text: string
  id: string
  kind?: 'heading' | 'attachment' | 'highlight'
  /** Shared asset URL for an attachment or highlight entry. */
  url?: string
  /** Occurrence among blocks with the same URL (0-based). */
  attachmentIndex?: number
  /** Highlight to reveal when a highlight entry is clicked. */
  highlightId?: string
  /** Colour of the PDF highlight this entry points to. */
  highlightColor?: PdfHighlightColor
  /** Full text for the tooltip when `text` is shortened. */
  fullText?: string
}

const TOC_TEXT_LIMIT = 48

function stringField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function fileNameFromUrl(url: string): string {
  const rawPath = url.split('path=')[1]?.split('&')[0] ?? url
  let decoded = rawPath
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    // Keep the raw value when it is not valid percent-encoding.
  }
  const clean = decoded.split(/[?#]/)[0] ?? ''
  return clean.split('/').pop() || url
}

export function truncateTocText(value: string, limit = TOC_TEXT_LIMIT): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (normalized.length <= limit) return normalized
  return `${normalized.slice(0, Math.max(1, limit - 1)).trimEnd()}…`
}

export function generateDocumentTOC(blocks: FlowBlock[] | undefined, markdown: string): TOCItem[] {
  if (blocks === undefined || blocks.length === 0) {
    return generateTOC(markdown)
  }

  const items: TOCItem[] = []
  let currentLevel = 0
  let attachmentOrdinal = 0
  const occurrences = new Map<string, number>()

  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'header') {
      const raw = typeof block.data?.text === 'string' ? block.data.text : ''
      const display = headingDisplayText(raw)
      if (display === '') continue
      const level = Math.min(Math.max(Number(block.data?.level) || 1, 1), 6)
      currentLevel = level
      items.push({
        level,
        text: display,
        id: headingIdFromText(display),
        kind: 'heading',
      })
      continue
    }

    let url = ''
    let name = ''
    let isPdf = false
    if (block.type === 'pdf') {
      url = stringField(block.data?.url)
      name = stringField(block.data?.name)
      isPdf = true
    } else if (block.type === 'attachment') {
      const file = (block.data?.file ?? {}) as Record<string, unknown>
      url = stringField(file.url)
      name = stringField(file.name) || stringField(block.data?.title)
    }
    if (url === '') continue
    if (name === '') name = fileNameFromUrl(url)

    const attachmentIndex = occurrences.get(url) ?? 0
    occurrences.set(url, attachmentIndex + 1)
    attachmentOrdinal += 1
    const attachmentLevel = Math.min(currentLevel > 0 ? currentLevel + 1 : 1, 6)
    const attachmentId = `attachment-${attachmentOrdinal}`
    items.push({
      level: attachmentLevel,
      text: truncateTocText(name),
      fullText: name,
      id: attachmentId,
      kind: 'attachment',
      url,
      attachmentIndex,
    })

    if (!isPdf) continue
    const highlights = normalizePdfHighlights(block.data?.highlights)
    highlights.forEach((highlight, highlightIndex) => {
      const quote = highlight.text.trim() === '' ? 'Highlight' : highlight.text
      items.push({
        level: Math.min(attachmentLevel + 1, 6),
        text: truncateTocText(quote),
        fullText: quote,
        id: `${attachmentId}-highlight-${highlight.id || highlightIndex}`,
        kind: 'highlight',
        url,
        attachmentIndex,
        highlightId: highlight.id,
        highlightColor: highlight.color,
      })
    })
  }

  return items
}
