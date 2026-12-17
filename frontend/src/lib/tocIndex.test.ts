import { describe, expect, it } from 'vitest'

import type { FlowBlock } from '../blockEditor/markdownCodec'
import { documentAttachmentsFromBlocks } from './documentAttachments'
import { generateDocumentTOC, truncateTocText } from './tocIndex'

const blocks: FlowBlock[] = [
  { type: 'header', data: { text: 'Overview', level: 1 } },
  { type: 'paragraph', data: { text: 'Intro' } },
  {
    type: 'pdf',
    data: {
      url: '/api/files?path=report.pdf',
      name: 'report.pdf',
      highlights: [
        {
          id: 'hl-1',
          page: 1,
          color: 'amber',
          rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.05 }],
          text: 'A long highlighted sentence that should be shortened in the index panel.',
        },
      ],
    },
  },
  { type: 'header', data: { text: 'Details', level: 2 } },
  { type: 'attachment', data: { file: { url: '/api/files?path=data.csv', name: 'data.csv' } } },
]

describe('document attachments and index entries', () => {
  it('lists attachment links from blocks with occurrence indexes', () => {
    expect(documentAttachmentsFromBlocks(blocks)).toEqual([
      { name: 'report.pdf', url: '/api/files?path=report.pdf', kind: 'pdf' },
      { name: 'data.csv', url: '/api/files?path=data.csv', kind: 'attachment' },
    ])
  })

  it('nests attachments under their heading and highlights under the PDF', () => {
    const items = generateDocumentTOC(blocks, '')
    expect(items.map((item) => [item.kind, item.level, item.text])).toEqual([
      ['heading', 1, 'Overview'],
      ['attachment', 2, 'report.pdf'],
      ['highlight', 3, truncateTocText('A long highlighted sentence that should be shortened in the index panel.')],
      ['heading', 2, 'Details'],
      ['attachment', 3, 'data.csv'],
    ])
    expect(items[2]?.url).toBe('/api/files?path=report.pdf')
    expect(items[2]?.highlightId).toBe('hl-1')
    expect(items[2]?.fullText).toContain('long highlighted sentence')
  })

  it('truncates long index text', () => {
    expect(truncateTocText('a'.repeat(80), 12)).toBe(`${'a'.repeat(11)}…`)
  })
})
