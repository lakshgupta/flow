import { describe, expect, it, vi } from 'vitest'

// The attachment tool extends the official `@editorjs/attaches` class, which
// pulls in Editor.js internals that cannot run in jsdom.
vi.mock('@editorjs/attaches', () => ({ default: class {} }))

import { fileNameAndExtension, normalizeAttachmentData, normalizeAttachmentFile } from './FlowAttachment'
import { pdfDisplayName } from './FlowPDF'
import { commandRunSummary } from './FlowCommand'
import type { CommandRunStatus } from '../../../lib/api'

describe('fileNameAndExtension', () => {
  it('reads a document-local asset URL and decodes it', () => {
    expect(fileNameAndExtension('/api/files?path=data%2Fcontent%2Fgraph%2FQ3%20report.pdf')).toEqual({
      name: 'Q3 report.pdf',
      extension: 'pdf',
    })
  })

  it('handles a direct URL and a name without an extension', () => {
    expect(fileNameAndExtension('/uploads/diagram.png')).toEqual({ name: 'diagram.png', extension: 'png' })
    expect(fileNameAndExtension('/uploads/README')).toEqual({ name: 'README', extension: '' })
  })
})

describe('normalizeAttachmentFile', () => {
  it('backfills the extension the markdown codec cannot store', () => {
    // A codec-parsed block keeps only the link label and URL.
    expect(normalizeAttachmentFile({ url: '/api/files?path=data%2Freport.pdf', name: 'Q3 report' })).toEqual({
      url: '/api/files?path=data%2Freport.pdf',
      name: 'Q3 report',
      extension: 'pdf',
    })
  })

  it('leaves stored data untouched so a round-trip does not rewrite the block', () => {
    const stored = { url: '/api/files?path=notes.txt', name: 'notes.txt', extension: 'txt', size: 12 }
    expect(normalizeAttachmentFile(stored)).toEqual(stored)
  })

  it('falls back to the URL file name when the label is missing', () => {
    expect(normalizeAttachmentFile({ url: '/uploads/scan.pdf' })).toEqual({
      url: '/uploads/scan.pdf',
      name: 'scan.pdf',
      extension: 'pdf',
    })
  })
})

describe('normalizeAttachmentData', () => {
  it('keeps an explicit title and always yields a file object', () => {
    expect(normalizeAttachmentData({ title: 'Quarterly report' })).toEqual({
      file: { url: '', name: '' },
      title: 'Quarterly report',
    })
  })

  it('falls back to the file name, because the card has no other label', () => {
    expect(normalizeAttachmentData({ file: { url: '/uploads/scan.pdf', name: 'scan.pdf' } })).toEqual({
      file: { url: '/uploads/scan.pdf', name: 'scan.pdf', extension: 'pdf' },
      title: 'scan.pdf',
    })
  })
})

describe('pdfDisplayName', () => {
  it('prefers the stored name and falls back to the URL file name', () => {
    expect(pdfDisplayName({ url: '/api/files?path=x.pdf', name: 'Spec' })).toBe('Spec')
    expect(pdfDisplayName({ url: '/api/files?path=data%2FSpec.pdf', name: '  ' })).toBe('Spec.pdf')
  })

  it('labels an unreadable URL instead of showing an empty name', () => {
    expect(pdfDisplayName({ url: '', name: '' })).toBe('PDF document')
  })
})

describe('commandRunSummary', () => {
  const base: CommandRunStatus = {
    runId: 'r1',
    commandId: 'graph/command',
    taskName: 'default',
    status: 'running',
    exitCode: 0,
    error: '',
    output: '',
    startedAt: '2026-09-20T00:00:00Z',
    finishedAt: '',
    durationMs: 0,
  }

  it('describes each terminal state', () => {
    expect(commandRunSummary(base)).toBe('Running…')
    expect(commandRunSummary({ ...base, status: 'success', exitCode: 0 })).toBe('Finished (exit 0)')
    expect(commandRunSummary({ ...base, status: 'cancelled' })).toBe('Cancelled')
    expect(commandRunSummary({ ...base, status: 'timeout' })).toBe('Timed out')
    expect(commandRunSummary({ ...base, status: 'failed', exitCode: 2 })).toBe('Failed (exit 2)')
    expect(commandRunSummary({ ...base, status: 'failed', error: 'boom' })).toBe('Failed: boom')
  })
})
