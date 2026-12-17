/**
 * Attachment links carried by a document's blocks.
 *
 * The content tree lists these under the node row; the same shape is returned
 * by the backend tree projection and derived again from live blocks when a
 * document saves. PDF blocks count as attachments too, and their occurrence
 * index lets a click focus the right block when a file is embedded twice.
 */

import type { FlowBlock } from '../blockEditor/markdownCodec'
import type { GraphTreeAttachmentData } from '../types'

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

export function documentAttachmentsFromBlocks(blocks: FlowBlock[] | undefined): GraphTreeAttachmentData[] {
  if (blocks === undefined) return []
  const attachments: GraphTreeAttachmentData[] = []
  const occurrences = new Map<string, number>()
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue
    let url = ''
    let name = ''
    let kind: GraphTreeAttachmentData['kind'] | null = null
    if (block.type === 'pdf') {
      url = stringField(block.data?.url)
      name = stringField(block.data?.name)
      kind = 'pdf'
    } else if (block.type === 'attachment') {
      const file = (block.data?.file ?? {}) as Record<string, unknown>
      url = stringField(file.url)
      name = stringField(file.name) || stringField(block.data?.title)
      kind = 'attachment'
    }
    if (url === '' || kind === null) continue
    if (name === '') name = fileNameFromUrl(url)
    const index = occurrences.get(url) ?? 0
    occurrences.set(url, index + 1)
    attachments.push({ name, url, kind, ...(index > 0 ? { index } : {}) })
  }
  return attachments
}
