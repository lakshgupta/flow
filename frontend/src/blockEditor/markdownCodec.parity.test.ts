/**
 * Cross-codec parity: the frontend codec is asserted against the SAME fixture
 * the Go codec is (`internal/blockjson/testdata/codec-parity.json`, checked by
 * `codec_parity_test.go`). It is the only place both implementations are pinned
 * to one source of truth, so drift on either side fails one of the two suites.
 *
 * Each case asserts the full contract:
 *   markdown → blocks   equals the encoded blocks
 *   blocks → markdown    is byte-identical to the source markdown
 *   markdown → blocks → markdown is a fixed point
 *
 * Only canonical spellings belong in the fixture (byte-identity has to hold);
 * the non-canonical inputs the promotion rule must NOT rewrite are pinned by the
 * `embed block boundaries` block below, mirrored in the Go test file.
 */
import { describe, expect, it } from 'vitest'

// Imported (rather than read at runtime) so the fixture is resolved and typed by
// the bundler, exactly like any other module in the app.
import parityFixture from '../../../internal/blockjson/testdata/codec-parity.json'

import { markdownToBlocks, blocksToMarkdown, type FlowBlock } from './markdownCodec'

interface ParityCase {
  name: string
  markdown: string
  blocks: FlowBlock[]
}

interface ParityFixture {
  cases: ParityCase[]
}

const fixture = parityFixture as unknown as ParityFixture
if (!Array.isArray(fixture.cases) || fixture.cases.length === 0) {
  throw new Error('parity fixture has no cases')
}

describe('codec parity fixture (shared with internal/blockjson)', () => {
  it('covers the embed constructs', () => {
    const types = new Set(fixture.cases.flatMap((testCase) => testCase.blocks.map((block) => block.type)))
    for (const expected of ['attachment', 'pdf', 'command', 'image', 'paragraph']) {
      expect(types).toContain(expected)
    }
  })

  for (const testCase of fixture.cases) {
    it(`round-trips ${testCase.name}`, () => {
      const parsed = markdownToBlocks(testCase.markdown)
      expect(parsed).toEqual(testCase.blocks)
      expect(blocksToMarkdown(testCase.blocks)).toBe(testCase.markdown)
      expect(blocksToMarkdown(parsed)).toBe(testCase.markdown)
    })
  }
})

describe('embed block boundaries', () => {
  it('promotes only a paragraph whose sole child is a simple asset link', () => {
    const cases = [
      '[report.pdf](/api/files?path=/docs/report.pdf) and more text',
      '[**report.pdf**](/api/files?path=/docs/report.pdf)',
      '[report.pdf](https://example.com/api/report.pdf)',
      '[report.pdf](/api/files)',
      '[report.pdf](/api/files?path=)',
      '[](/api/files?path=/docs/report.pdf)',
    ]

    for (const markdown of cases) {
      expect(markdownToBlocks(markdown).map((block) => block.type), markdown).toEqual(['paragraph'])
    }
  })

  it('picks a PDF reader by extension and an attachment otherwise', () => {
    const pdf = markdownToBlocks('[report.pdf](/api/files?path=/docs/report.pdf)')
    expect(pdf[0]).toEqual({ type: 'pdf', data: { url: '/api/files?path=/docs/report.pdf', name: 'report.pdf' } })

    const uppercase = markdownToBlocks('[report.PDF](/api/files?path=/docs/report.PDF)')
    expect(uppercase[0].type).toBe('pdf')

    const attachment = markdownToBlocks('[sheet.csv](/api/files?path=/data/sheet.csv)')
    expect(attachment[0]).toEqual({
      type: 'attachment',
      data: { file: { url: '/api/files?path=/data/sheet.csv', name: 'sheet.csv', extension: 'csv' } },
    })

    // The label is the display name, but the extension comes from the path, so
    // renaming a link cannot change which reader opens the file.
    const renamed = markdownToBlocks('[Q3 numbers](/api/files?path=/data/sheet.csv)')
    expect(renamed[0].data).toEqual({
      file: { url: '/api/files?path=/data/sheet.csv', name: 'Q3 numbers', extension: 'csv' },
    })
  })

  it('keeps a valueless flow-command fence as a code block', () => {
    for (const markdown of ['```flow-command\n```', '```flow-command\n\n```', '```flow-command\n   \n\t\n```']) {
      const blocks = markdownToBlocks(markdown)
      expect(blocks.map((block) => block.type), markdown).toEqual(['code'])
      expect(blocks[0].data.lang, markdown).toBe('flow-command')
    }
  })

  it('reads the command id and task from the fence, trimmed', () => {
    const blocks = markdownToBlocks(
      '```flow-command\n  development/20260907-001-FEAT-command-taskfile-execution  \n  build  \n```',
    )
    expect(blocks[0]).toEqual({
      type: 'command',
      data: { documentId: 'development/20260907-001-FEAT-command-taskfile-execution', task: 'build' },
    })
    expect(blocks[0].data.lang).toBeUndefined()
  })

  it('drops embed blocks with no target instead of emitting half-written markdown', () => {
    expect(blocksToMarkdown([{ type: 'attachment', data: { file: { name: 'x.txt' } } }])).toBe('')
    expect(blocksToMarkdown([{ type: 'attachment', data: {} }])).toBe('')
    expect(blocksToMarkdown([{ type: 'pdf', data: { name: 'x.pdf' } }])).toBe('')
    expect(blocksToMarkdown([{ type: 'command', data: {} }])).toBe('')
    // A nameless but addressable asset falls back to its URL as the label.
    expect(blocksToMarkdown([{ type: 'pdf', data: { url: '/api/files?path=/a.pdf' } }])).toBe(
      '[/api/files?path=/a.pdf](/api/files?path=/a.pdf)',
    )
  })
})
