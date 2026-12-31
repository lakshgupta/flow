import { describe, expect, it } from 'vitest'

import type { InlineReference } from '../types'
import type { FlowBlock } from './markdownCodec'
import { resolveReferenceBlocks, unresolveReferenceBlocks } from './referenceLinks'

const NOTE: InlineReference = {
  token: '[[note-2]]',
  raw: 'note-2',
  targetId: 'note-2',
  targetType: 'note',
  targetGraph: 'design',
  targetTitle: 'Design note',
  targetPath: 'design/note-2.md',
  targetBreadcrumb: 'design > Design note',
}

const TASK: InlineReference = {
  token: '[[task-1]]',
  raw: 'task-1',
  targetId: 'task-1',
  targetType: 'task',
  targetGraph: 'development',
  targetTitle: 'Parser retry budget',
  targetPath: 'development/task-1.md',
  targetBreadcrumb: 'development > Parser retry budget',
}

const REFERENCES = [NOTE, TASK]

function paragraph(text: string): FlowBlock {
  return { type: 'paragraph', data: { text } }
}

describe('resolveReferenceBlocks', () => {
  it('turns a resolved token into a link labelled with the target title', () => {
    const blocks = [paragraph('See [[note-2]] now')]

    const resolved = resolveReferenceBlocks(blocks, REFERENCES)

    expect(resolved).toEqual([
      paragraph('See <a href="#flow-reference?target=note-2&amp;graph=design&amp;token=%5B%5Bnote-2%5D%5D">Design note</a> now'),
    ])
    expect(resolved[0].data.text).toContain('target=note-2')
    expect(resolved[0].data.text).toContain('graph=design')
  })

  it('leaves tokens that do not resolve as literal text', () => {
    const blocks = [paragraph('See [[missing-doc]] and [[note-2]]')]

    const resolved = resolveReferenceBlocks(blocks, REFERENCES)

    expect(resolved[0].data.text).toBe(
      'See [[missing-doc]] and <a href="#flow-reference?target=note-2&amp;graph=design&amp;token=%5B%5Bnote-2%5D%5D">Design note</a>',
    )
  })

  it('resolves tokens inside list item content', () => {
    const blocks: FlowBlock[] = [
      { type: 'list-item', data: { marker: 'bullet', depth: 0, content: 'intro [[note-2]]' } },
      { type: 'list-item', data: { marker: 'check', depth: 0, content: 'do [[task-1]]', checked: false } },
    ]

    const resolved = resolveReferenceBlocks(blocks, REFERENCES)

    expect(resolved[0].data.content).toContain('>Design note</a>')
    expect(resolved[1].data.content).toContain('Parser retry budget</a>')
  })

  it('never rewrites code, raw markdown or media blocks', () => {
    const blocks: FlowBlock[] = [
      { type: 'code', data: { code: 'const a = "[[note-2]]"', lang: 'js' } },
      { type: 'mermaid', data: { code: 'graph TD\nA[[note-2]]' } },
      { type: 'rawMarkdown', data: { source: 'see [[note-2]]' } },
      { type: 'paragraph', data: { text: 'ok <code>[[note-2]]</code> and <a href="https://x.test">[[note-2]]</a>' } },
    ]

    const resolved = resolveReferenceBlocks(blocks, REFERENCES)

    expect(resolved).toEqual(blocks)
    expect(resolved).toBe(blocks)
  })

  it('resolves tokens inside legacy and rich table cells', () => {
    const blocks: FlowBlock[] = [
      { type: 'table', data: { content: [['cell [[note-2]]', { html: 'rich [[task-1]]', background: 'mint' }]] } },
    ]

    const resolved = resolveReferenceBlocks(blocks, REFERENCES)
    const row = resolved[0].data.content as unknown[][]
    expect(row[0][0]).toContain('>Design note</a>')
    expect((row[0][1] as { html: string; background: string }).html).toContain('>Parser retry budget</a>')
    expect((row[0][1] as { background: string }).background).toBe('mint')

    const restored = unresolveReferenceBlocks(resolved)
    expect(restored).toEqual(blocks)
  })

  it('returns the same array when nothing resolves', () => {
    const blocks = [paragraph('plain text')]

    expect(resolveReferenceBlocks(blocks, REFERENCES)).toBe(blocks)
    expect(resolveReferenceBlocks(blocks, undefined)).toBe(blocks)
    expect(resolveReferenceBlocks(blocks, [])).toBe(blocks)
  })

  it('keeps untouched markup byte-identical (no re-serialization churn)', () => {
    const blocks = [paragraph('a<br/>b &amp; c')]

    expect(resolveReferenceBlocks(blocks, REFERENCES)[0].data.text).toBe('a<br/>b &amp; c')
  })

  it('skips tokens already inside a link or a code span', () => {
    const inLink = paragraph('<a href="https://example.test/[[note-2]]">[[note-2]]</a>')
    const inCode = paragraph('run <code>[[note-2]]</code> please')

    const linked = resolveReferenceBlocks([inLink], REFERENCES)
    const coded = resolveReferenceBlocks([inCode], REFERENCES)
    expect(linked[0]).toBe(inLink)
    expect(coded[0]).toBe(inCode)
  })

  it('resolves a token nested in inline markup', () => {
    const blocks = [paragraph('<b>[[note-2]]</b>')]

    expect(resolveReferenceBlocks(blocks, REFERENCES)[0].data.text).toBe(
      '<b><a href="#flow-reference?target=note-2&amp;graph=design&amp;token=%5B%5Bnote-2%5D%5D">Design note</a></b>',
    )
  })

  it('leaves an already-resolved block untouched', () => {
    const block = paragraph('<a href="#flow-reference?target=note-2&amp;token=%5B%5Bnote-2%5D%5D">Design note</a>')

    const resolved = resolveReferenceBlocks([block], REFERENCES)
    expect(resolved[0]).toBe(block)
  })
})

describe('unresolveReferenceBlocks', () => {
  it('restores the canonical token from a flow-reference anchor', () => {
    const blocks = [paragraph('See <a href="#flow-reference?target=note-2&amp;graph=design&amp;token=%5B%5Bnote-2%5D%5D">Design note</a> now')]

    expect(unresolveReferenceBlocks(blocks)).toEqual([paragraph('See [[note-2]] now')])
  })

  it('never double-wraps a token that already carries brackets', () => {
    const blocks = [paragraph('<a href="#flow-reference?target=note-2&token=%5B%5Bnote-2%5D%5D">Design note</a>')]

    expect(unresolveReferenceBlocks(blocks)[0].data.text).toBe('[[note-2]]')
  })

  it('accepts a bare token written by the reference picker', () => {
    const blocks = [paragraph('<a href="#flow-reference?target=doc-1&amp;graph=design&amp;token=Design%20note">Design note</a>')]

    expect(unresolveReferenceBlocks(blocks)[0].data.text).toBe('[[Design note]]')
  })

  it('leaves ordinary links, assets and untokened reference links alone', () => {
    const blocks = [
      paragraph('<a href="https://example.test/x">plain</a>'),
      paragraph('<a href="/api/files?path=assets%2Fx.pdf">report</a>'),
      paragraph('<a href="#flow-reference?target=doc-1">no token</a>'),
      paragraph('<b>no links here</b>'),
    ]

    expect(unresolveReferenceBlocks(blocks)).toEqual(blocks)
    expect(unresolveReferenceBlocks(blocks)).toBe(blocks)
  })

  it('restores tokens inside list items too', () => {
    const blocks: FlowBlock[] = [
      { type: 'list-item', data: { marker: 'bullet', depth: 0, content: 'intro <a href="#flow-reference?target=note-2&token=%5B%5Bnote-2%5D%5D">Design note</a>' } },
    ]

    expect(unresolveReferenceBlocks(blocks)[0].data.content).toBe('intro [[note-2]]')
  })
})

describe('round trip', () => {
  it('resolve → unresolve returns the stored blocks exactly', () => {
    const blocks: FlowBlock[] = [
      paragraph('See [[note-2]] and [[task-1]]'),
      paragraph('unresolved [[missing]] stays'),
      { type: 'list-item', data: { marker: 'ordered', depth: 0, content: 'a [[note-2]]' } },
      { type: 'list-item', data: { marker: 'check', depth: 0, content: 'b [[task-1]]', checked: true } },
      { type: 'code', data: { code: 'x = "[[note-2]]"', lang: 'python' } },
    ]

    const roundTripped = unresolveReferenceBlocks(resolveReferenceBlocks(blocks, REFERENCES))

    expect(roundTripped).toEqual(blocks)
    // No-op paths must preserve identity so echo/save markers keep comparing equal.
    expect(resolveReferenceBlocks(blocks, REFERENCES) === blocks).toBe(false)
    expect(unresolveReferenceBlocks(blocks)).toBe(blocks)
  })

  it('round-trips a label containing markdown-significant characters', () => {
    const references: InlineReference[] = [{ ...NOTE, raw: 'a & b <c>', token: '[[a & b <c>]]', targetTitle: 'A & B <c>' }]
    const blocks = [paragraph('x [[a & b <c>]] y')]

    expect(unresolveReferenceBlocks(resolveReferenceBlocks(blocks, references))).toEqual(blocks)
  })
})
