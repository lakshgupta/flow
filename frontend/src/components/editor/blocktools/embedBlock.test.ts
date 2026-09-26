import { describe, expect, it } from 'vitest'

import { embedBlockForFile, extensionOf, imageBlockData, isPDFFile } from './embedBlock'

describe('extensionOf', () => {
  it('reads the extension from a plain and a query-suffixed name', () => {
    expect(extensionOf('report.pdf')).toBe('pdf')
    expect(extensionOf('report.PDF?download=1')).toBe('pdf')
    expect(extensionOf('archive.tar.gz')).toBe('gz')
  })

  it('returns an empty string when there is no extension', () => {
    expect(extensionOf('README')).toBe('')
    expect(extensionOf('/api/files?path=notes')).toBe('')
    // A leading dot is a hidden file, not an extension.
    expect(extensionOf('/tmp/.env')).toBe('')
  })
})

describe('imageBlockData', () => {
  it('nests the url under `file`, which is the only place the image tool reads', () => {
    expect(imageBlockData('/api/files?path=x.png')).toEqual({ file: { url: '/api/files?path=x.png' } })
  })
})

describe('isPDFFile', () => {
  it('accepts a PDF by MIME type or by name', () => {
    expect(isPDFFile({ name: 'x', type: 'application/pdf' })).toBe(true)
    expect(isPDFFile({ name: 'report.pdf' })).toBe(true)
    expect(isPDFFile({ name: 'report.csv', type: 'text/csv' })).toBe(false)
  })
})

describe('embedBlockForFile', () => {
  it('maps a PDF to the reader block, keeping its name', () => {
    expect(embedBlockForFile({ name: 'spec.pdf', type: 'application/pdf' }, '/api/files?path=spec.pdf')).toEqual({
      type: 'pdf',
      data: { url: '/api/files?path=spec.pdf', name: 'spec.pdf' },
    })
  })

  it('maps any other file to an attachment card with its extension and size', () => {
    expect(embedBlockForFile({ name: 'sheet.csv', type: 'text/csv' }, '/api/files?path=sheet.csv', 2048)).toEqual({
      type: 'attachment',
      data: { file: { url: '/api/files?path=sheet.csv', name: 'sheet.csv', extension: 'csv', size: 2048 } },
    })
  })

  it('omits a missing extension or size rather than storing empty fields', () => {
    expect(embedBlockForFile({ name: 'README' }, '/api/files?path=README')).toEqual({
      type: 'attachment',
      data: { file: { url: '/api/files?path=README', name: 'README' } },
    })
  })
})
