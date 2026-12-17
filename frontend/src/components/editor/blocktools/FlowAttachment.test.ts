import type { API } from '@editorjs/editorjs'
import { describe, expect, it, vi } from 'vitest'

import { attachmentToolData, FlowAttachment } from './FlowAttachment'

describe('attachmentToolData', () => {
  it('keeps an empty block empty so the tool draws its upload button', () => {
    // The attaches tool only renders "Select file to upload" when
    // `pluginHasData()` is false, and filled-in empty strings count as data.
    expect(attachmentToolData(undefined)).toEqual({ title: '', file: {} })
    expect(attachmentToolData({ file: { url: '', name: '' } })).toEqual({ title: '', file: {} })
  })

  it('keeps the file and its label for a block that has one', () => {
    const data = attachmentToolData({
      file: { url: '/api/files?path=assets%2Fdata.csv', name: 'data.csv', extension: 'csv' },
      title: 'Raw data',
    })

    expect(data.title).toBe('Raw data')
    expect(data.file).toMatchObject({ url: '/api/files?path=assets%2Fdata.csv', extension: 'csv' })
  })

  it('labels a file-only block with its file name, as markdown carries only a link label', () => {
    const data = attachmentToolData({ file: { url: '/api/files?path=assets%2Fdata.csv', name: '' } })

    expect(data.title).toBe('data.csv')
  })
})

function makeTool(
  data: { file: { url?: string; name?: string }; title?: string },
  upload: (file: File) => Promise<string>,
): { tool: FlowAttachment; inserted: ReturnType<typeof vi.fn>; insertedBlock: { dispatchChange: ReturnType<typeof vi.fn> } } {
  const insertedBlock = { dispatchChange: vi.fn() }
  const inserted = vi.fn(() => insertedBlock)
  const api = {
    styles: { block: 'cdx-block', button: 'cdx-button', loader: 'cdx-loader' },
    i18n: { t: (key: string) => key },
    notifier: { show: vi.fn() },
    blocks: {
      getBlockByIndex: () => insertedBlock,
      getCurrentBlockIndex: () => 0,
      getBlockIndex: () => 3,
      insert: inserted,
    },
  } as unknown as API
  const tool = new FlowAttachment({
    data,
    config: { upload },
    api,
    block: { id: 'block-1' },
    readOnly: false,
  } as never)
  return { tool, inserted, insertedBlock }
}

function chooseFile(holder: HTMLElement, file: File): void {
  const button = holder.querySelector<HTMLElement>('.cdx-attaches__button')
  expect(button).not.toBeNull()
  button?.click()
  const input = document.querySelector<HTMLInputElement>('body > input[type=file]')
  expect(input).not.toBeNull()
  if (input === null) return
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  input.dispatchEvent(new Event('change'))
}

describe('FlowAttachment uploads and downloads', () => {
  it('replaces the block with a pdf block when a PDF is uploaded', async () => {
    const upload = vi.fn(async () => '/api/files?path=assets%2Fspec.pdf')
    const { tool, inserted, insertedBlock } = makeTool({ file: { url: '', name: '' } }, upload)
    const holder = tool.render()
    document.body.appendChild(holder)

    chooseFile(holder, new File(['%PDF-1.4'], 'spec.pdf', { type: 'application/pdf' }))

    await vi.waitFor(() => {
      expect(inserted).toHaveBeenCalledWith(
        'pdf',
        { url: '/api/files?path=assets%2Fspec.pdf', name: 'spec.pdf' },
        undefined,
        3,
        true,
        true,
      )
    })
    expect(insertedBlock.dispatchChange).toHaveBeenCalled()
    holder.remove()
  })

  it('keeps a non-PDF attachment and labels its download link', async () => {
    const upload = vi.fn(async () => '/api/files?path=assets%2Fdata.csv')
    const { tool, inserted } = makeTool({ file: { url: '', name: '' } }, upload)
    const holder = tool.render()
    document.body.appendChild(holder)

    chooseFile(holder, new File(['a,b'], 'data.csv', { type: 'text/csv' }))

    await vi.waitFor(() => {
      expect(holder.querySelector('a.cdx-attaches__download-button')).not.toBeNull()
    })
    expect(inserted).not.toHaveBeenCalled()
    const link = holder.querySelector<HTMLAnchorElement>('a.cdx-attaches__download-button')
    expect(link?.getAttribute('download')).toBe('data.csv')
    expect(link?.getAttribute('aria-label')).toBe('Download data.csv')
    holder.remove()
  })

  it('makes a stored attachment link an explicit download', () => {
    const { tool } = makeTool(
      { file: { url: '/api/files?path=assets%2Freport.pdf', name: 'report.pdf' }, title: '' },
      async () => '/api/files?path=assets%2Freport.pdf',
    )
    const holder = tool.render()
    const link = holder.querySelector<HTMLAnchorElement>('a.cdx-attaches__download-button')

    expect(link?.getAttribute('download')).toBe('report.pdf')
    expect(link?.title).toBe('Download report.pdf')
  })
})
