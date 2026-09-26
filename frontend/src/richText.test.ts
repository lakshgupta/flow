import { describe, expect, it } from 'vitest'

import { markdownToHTML, parseFlowDateHref, parseFlowReferenceHref, parseFlowAssetHref } from './richText'

describe('markdownToHTML', () => {
  it('renders empty input as an empty paragraph', () => {
    expect(markdownToHTML('')).toBe('<p></p>')
    expect(markdownToHTML('   \n  ')).toBe('<p></p>')
  })

  it('renders basic markdown', () => {
    const html = markdownToHTML('# Title\n\nsome **bold** text')
    expect(html).toContain('<h1')
    expect(html).toContain('<strong>bold</strong>')
  })

  it('renders fenced code blocks with language', () => {
    const html = markdownToHTML('```js\nconst x = 1\n```')
    expect(html).toContain('language-js')
  })

  it('renders GFM tables and keeps task list markers as text (pre-existing markdown-it behavior)', () => {
    const html = markdownToHTML('| a | b |\n| --- | --- |\n| 1 | 2 |\n\n- [x] done\n- [ ] todo')
    expect(html).toContain('<table>')
    expect(html).toContain('<li>[x] done</li>')
  })

  it('renders KaTeX math', () => {
    const html = markdownToHTML('$$\ne = mc^2\n$$')
    expect(html).toContain('katex')
  })

  it('keeps mermaid/excalidraw/math fences as code blocks for section renderers', () => {
    const html = markdownToHTML('```mermaid\ngraph TD; A-->B;\n```')
    expect(html).toContain('language-mermaid')
  })

  it('escapes and preserves flow reference tokens without a resolver', () => {
    const html = markdownToHTML('a [[graph2 > Task1]] test')
    expect(html).toContain('[[graph2 &gt; Task1]]')
  })

  it('resolves inline references against the provided set', () => {
    const html = markdownToHTML('see [[Task1]] now', [
      {
        token: '[[Task1]]',
        targetId: 'doc-1',
        targetGraph: '',
        targetTitle: 'Task One',
        targetPath: 'data/content/doc-1.md',
        targetBreadcrumb: '',
        raw: '[[Task1]]',
        targetType: 'note',
      },
    ])
    expect(html).toContain('href="#flow-reference?target=doc-1')
    expect(html).toContain('Task One')
  })

  it('unescapes double-bracket escapes before rendering', () => {
    const html = markdownToHTML('literal \\[[not a link]] here')
    expect(html).toContain('[[not a link]]')
  })
})

describe('parseFlowDateHref', () => {
  it('parses valid flow-date hrefs', () => {
    expect(parseFlowDateHref('#flow-date?date=2026-09-19')).toEqual({ date: '2026-09-19' })
  })

  it('rejects invalid dates and unrelated hrefs', () => {
    expect(parseFlowDateHref('#flow-date?date=nope')).toBeNull()
    expect(parseFlowDateHref('#other?date=2026-09-19')).toBeNull()
  })
})

describe('parseFlowReferenceHref', () => {
  it('parses target and graph', () => {
    expect(parseFlowReferenceHref('#flow-reference?target=doc1&graph=g1&token=t'))
      .toEqual({ documentId: 'doc1', graphPath: 'g1', token: 't' })
  })

  it('rejects hrefs missing target or token', () => {
    expect(parseFlowReferenceHref('#flow-reference?graph=g1')).toBeNull()
  })
})

describe('parseFlowAssetHref', () => {
  it('parses asset paths and pdf/thread kinds', () => {
    const asset = parseFlowAssetHref('/api/files?path=assets%2Freport.pdf')
    expect(asset).not.toBeNull()
    expect(asset?.name).toBe('report.pdf')
    expect(asset?.isPDF).toBe(true)
    expect(asset?.threadKind).toBe('pdf')
  })

  it('rejects non-asset hrefs', () => {
    expect(parseFlowAssetHref('/other?path=x')).toBeNull()
  })
})
