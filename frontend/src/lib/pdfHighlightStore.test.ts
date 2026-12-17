import { describe, expect, it, vi } from 'vitest'

import type { PdfHighlight } from '../blockEditor/pdfAnnotations'
import { getPdfHighlights, setPdfHighlights, subscribePdfHighlights } from './pdfHighlightStore'

function highlight(id: string): PdfHighlight {
  return {
    id,
    page: 1,
    color: 'amber',
    rects: [{ x: 0.1, y: 0.2, w: 0.2, h: 0.04 }],
    text: 'quoted text',
  }
}

describe('pdfHighlightStore', () => {
  it('shares highlights by URL and notifies subscribers', () => {
    const url = '/api/files?path=shared.pdf'
    const listener = vi.fn()
    const unsubscribe = subscribePdfHighlights(url, listener)

    setPdfHighlights(url, [highlight('one')])

    expect(getPdfHighlights(url)).toEqual([highlight('one')])
    expect(listener).toHaveBeenCalledWith([highlight('one')])

    setPdfHighlights(url, [highlight('one')])
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('keeps separate URLs independent', () => {
    setPdfHighlights('/api/files?path=a.pdf', [highlight('a')])
    setPdfHighlights('/api/files?path=b.pdf', [highlight('b')])
    expect(getPdfHighlights('/api/files?path=a.pdf')?.map((item) => item.id)).toEqual(['a'])
    expect(getPdfHighlights('/api/files?path=b.pdf')?.map((item) => item.id)).toEqual(['b'])
  })
})
