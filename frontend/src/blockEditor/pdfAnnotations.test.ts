import { describe, expect, it } from 'vitest'

import {
  hasPdfAnnotations,
  normalizePdfHeight,
  normalizePdfHighlightColor,
  normalizePdfHighlights,
  normalizePdfRect,
  normalizePdfZoom,
  parsePdfAnnotationsMarker,
  pdfAnnotationsFor,
  pdfAnnotationsMarker,
  PDF_DEFAULT_HEIGHT,
  PDF_MAX_HEIGHT,
  PDF_MAX_ZOOM,
  PDF_MIN_HEIGHT,
  PDF_MIN_ZOOM,
  withPdfAnnotations,
} from './pdfAnnotations'

const highlight = {
  id: 'a1',
  page: 2,
  color: 'green',
  rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.02 }],
  text: 'hello',
  note: 'why',
}

describe('normalizePdfZoom', () => {
  it('fits the column for anything unusable and clamps the rest', () => {
    expect(normalizePdfZoom(undefined)).toBe(0)
    expect(normalizePdfZoom('nope')).toBe(0)
    expect(normalizePdfZoom(0)).toBe(0)
    expect(normalizePdfZoom(-30)).toBe(0)
    expect(normalizePdfZoom(10)).toBe(PDF_MIN_ZOOM)
    expect(normalizePdfZoom(124.6)).toBe(125)
    expect(normalizePdfZoom(900)).toBe(PDF_MAX_ZOOM)
  })
})

describe('normalizePdfHeight', () => {
  it('starts at the default and stays inside the range', () => {
    expect(normalizePdfHeight(undefined)).toBe(PDF_DEFAULT_HEIGHT)
    expect(normalizePdfHeight('x')).toBe(PDF_DEFAULT_HEIGHT)
    expect(normalizePdfHeight(10)).toBe(PDF_MIN_HEIGHT)
    expect(normalizePdfHeight(640)).toBe(640)
    expect(normalizePdfHeight(5000)).toBe(PDF_MAX_HEIGHT)
  })
})

describe('normalizePdfHighlights', () => {
  it('clamps rects, sorts by page and drops unusable entries', () => {
    expect(normalizePdfRect({ x: -1, y: 2, w: 0.5, h: 0 })).toBeNull()
    expect(normalizePdfRect({ x: -1, y: 2, w: 3, h: 0.5 })).toEqual({ x: 0, y: 1, w: 1, h: 0.5 })

    const list = normalizePdfHighlights([
      { ...highlight, id: 'b', page: 5 },
      { ...highlight, id: 'a', page: 1 },
      { id: 'c', page: 0, rects: [{ x: 0, y: 0, w: 0.1, h: 0.1 }], text: '', color: 'amber' },
      { id: 'a', page: 3, rects: [{ x: 0, y: 0, w: 0.1, h: 0.1 }], text: '', color: 'amber' },
      'nonsense',
    ])

    expect(list.map((entry) => [entry.id, entry.page])).toEqual([
      ['a', 1],
      ['b', 5],
    ])
    expect(normalizePdfHighlightColor('pink')).toBe('amber')
    expect(normalizePdfHighlightColor('blue')).toBe('blue')
  })
})

describe('pdfAnnotationsMarker', () => {
  it('writes nothing for a block with only the defaults', () => {
    expect(hasPdfAnnotations({ url: '/a.pdf' })).toBe(false)
    expect(pdfAnnotationsMarker({ url: '/a.pdf' })).toBeNull()
    expect(pdfAnnotationsMarker({ url: '/a.pdf', zoom: 0, height: PDF_DEFAULT_HEIGHT })).toBeNull()
  })

  it('writes the reader state in one alphabetical marker line', () => {
    const marker = pdfAnnotationsMarker({
      url: '/api/files?path=report.pdf',
      name: 'report.pdf',
      zoom: 125,
      height: 640,
      highlights: [highlight],
    })

    expect(marker).toBe(
      '<!-- flow-pdf: {"height":640,"highlights":[{"color":"green","id":"a1","note":"why","page":2,' +
        '"rects":[{"h":0.02,"w":0.3,"x":0.1,"y":0.2}],"text":"hello"}],"zoom":125} -->',
    )
  })

  it('reads its own marker back', () => {
    const data = {
      zoom: 125,
      height: 640,
      highlights: [highlight],
    }
    const marker = pdfAnnotationsMarker(data)
    expect(parsePdfAnnotationsMarker(marker)).toEqual(pdfAnnotationsFor(data))
    expect(parsePdfAnnotationsMarker('<!-- flow-pdf: not json -->')).toBeNull()
    expect(parsePdfAnnotationsMarker('<!-- flow-indent: 2 -->')).toBeNull()
  })
})

describe('withPdfAnnotations', () => {
  it('adds the state to a pdf block and leaves other blocks alone', () => {
    const annotations = pdfAnnotationsFor({ zoom: 150, height: 700, highlights: [highlight] })

    expect(withPdfAnnotations({ type: 'pdf', data: { url: '/a.pdf', name: 'a.pdf' } }, annotations)).toEqual({
      type: 'pdf',
      data: {
        url: '/a.pdf',
        name: 'a.pdf',
        zoom: 150,
        height: 700,
        highlights: [expect.objectContaining({ id: 'a1' })],
      },
    })

    const paragraph = { type: 'paragraph', data: { text: 'x' } }
    expect(withPdfAnnotations(paragraph, annotations)).toBe(paragraph)
  })
})
