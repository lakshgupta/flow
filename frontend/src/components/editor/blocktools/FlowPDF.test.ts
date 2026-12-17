import type { API } from '@editorjs/editorjs'
import { describe, expect, it, vi } from 'vitest'

import { FlowPDF, type FlowPDFConfig } from './FlowPDF'

// The reader loads pdf.js only to draw pages, which jsdom cannot do. Keep the
// test to the block's own state and the empty state it renders.
vi.mock('pdfjs-dist', () => ({
  getDocument: () => ({ promise: Promise.reject(new Error('no canvas in jsdom')) }),
  TextLayer: class {},
}))

function makeTool(data: { url?: string; name?: string }, config: FlowPDFConfig = {}): FlowPDF {
  return new FlowPDF({ data, api: {} as API, config })
}

describe('FlowPDF empty state', () => {
  it('offers a button and a drop hint instead of a bare file input', () => {
    const holder = makeTool({}).render()

    const choose = holder.querySelector('.flow-pdf-block-empty button')
    expect(choose?.getAttribute('aria-label')).toBe('Choose a PDF')
    expect(choose?.querySelector('svg')).not.toBeNull()
    expect(holder.querySelector('.flow-pdf-block-empty')?.textContent).toContain('Drop a PDF here')

    // The real input is still there for the button to open, but out of sight.
    const input = holder.querySelector<HTMLInputElement>('input[type=file]')
    expect(input).not.toBeNull()
    expect(input?.accept).toContain('application/pdf')
    expect(input?.getAttribute('aria-label')).toBe('Choose a PDF file')
  })

  it('shows the reader controls and no picker for a block that has a file', () => {
    const holder = makeTool({ url: '/api/files?path=assets%2Fdoc.pdf', name: 'Spec' }).render()

    expect(holder.querySelector('input[type=file]')).toBeNull()
    expect(holder.querySelector('.flow-pdf-block-empty')).toBeNull()
    const toggle = holder.querySelector('.flow-pdf-block-toggle')
    expect(toggle?.getAttribute('aria-label')).toBe('Read here')
    expect(toggle?.querySelector('svg')).not.toBeNull()
    expect(holder.querySelector('.flow-pdf-block-open')?.getAttribute('aria-label')).toBe('Open in panel')
    expect(holder.querySelector('.flow-pdf-block-name')?.textContent).toBe('Spec')
    const download = holder.querySelector<HTMLAnchorElement>('.flow-pdf-block-download')
    expect(download?.getAttribute('aria-label')).toBe('Download Spec')
    expect(download?.querySelector('svg')).not.toBeNull()
    expect(download?.getAttribute('download')).toBe('Spec')
    expect(download?.getAttribute('href')).toBe('/api/files?path=assets%2Fdoc.pdf')
  })

  it('uploads a chosen file and saves its url and name', async () => {
    const upload = vi.fn(async () => '/api/files?path=assets%2Fdoc.pdf')
    const tool = makeTool({}, { upload })
    const holder = tool.render()

    const input = holder.querySelector<HTMLInputElement>('input[type=file]')
    const file = new File(['%PDF-1.4'], 'doc.pdf', { type: 'application/pdf' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    input?.dispatchEvent(new Event('change'))

    await vi.waitFor(() => {
      expect(tool.save()).toEqual({ url: '/api/files?path=assets%2Fdoc.pdf', name: 'doc.pdf' })
    })
    expect(upload).toHaveBeenCalledWith(file)
    expect(holder.querySelector('.flow-pdf-block-name')?.textContent).toContain('doc.pdf')
  })

  it('reports a failed upload and keeps the block empty', async () => {
    const upload = vi.fn(async () => {
      throw new Error('offline')
    })
    const tool = makeTool({}, { upload })
    const holder = tool.render()

    const input = holder.querySelector<HTMLInputElement>('input[type=file]')
    const file = new File(['%PDF-1.4'], 'doc.pdf', { type: 'application/pdf' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    input?.dispatchEvent(new Event('change'))

    await vi.waitFor(() => {
      expect(holder.querySelector('.flow-pdf-block-upload-error')?.textContent).toBe('Upload failed. Try again.')
    })
    expect(tool.save()).toEqual({ url: '', name: '' })
  })
})
