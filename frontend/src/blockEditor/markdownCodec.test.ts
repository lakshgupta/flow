import { describe, expect, it } from 'vitest'

import { markdownToBlocks, blocksToMarkdown, parseNormalized, type FlowBlock } from './markdownCodec'

/** md → blocks → md; the result must re-parse to the same normalized AST. */
function roundTrip(markdown: string): string {
  const blocks = markdownToBlocks(markdown)
  const out = blocksToMarkdown(blocks)
  expect(parseNormalized(out)).toEqual(parseNormalized(markdown))
  return out
}

/** md → blocks; assert block type sequence. */
function blockTypes(markdown: string): string[] {
  return markdownToBlocks(markdown).map((b) => b.type)
}

describe('block mapping', () => {
  it('empty document becomes a single empty paragraph', () => {
    expect(markdownToBlocks('')).toEqual([{ type: 'paragraph', data: { text: '' } }])
  })

  it('maps headings to header blocks (H1–H3)', () => {
    expect(blockTypes('# h1\n\n## h2\n\n### h3')).toEqual(['header', 'header', 'header'])
    const blocks = markdownToBlocks('## two')
    expect(blocks[0].data).toEqual({ text: 'two', level: 2 })
  })

  it('maps paragraphs with inline formatting', () => {
    const blocks = markdownToBlocks('hello **world**')
    expect(blocks[0].data.text).toBe('hello <b>world</b>')
  })

  it('maps every list item to its own block', () => {
    const bullets = markdownToBlocks('- a\n- b')
    expect(bullets.map((block) => block.type)).toEqual(['list-item', 'list-item'])
    expect(bullets.map((block) => block.data)).toEqual([
      { marker: 'bullet', depth: 0, content: 'a' },
      { marker: 'bullet', depth: 0, content: 'b' },
    ])
    const ordered = markdownToBlocks('1. one\n2. two')
    expect(ordered.every((block) => block.data.marker === 'ordered')).toBe(true)
  })

  it('maps bullet lists with disclosure glyphs to toggle items', () => {
    const markdown = '- ▾ Project\n  - child\n\n- ▸ Later\n  - child'
    const blocks = markdownToBlocks(markdown)
    expect(blocks.map((block) => block.type)).toEqual(['list-item', 'list-item', 'list-item', 'list-item'])
    expect(blocks[0].data).toEqual({ marker: 'toggle', depth: 0, content: 'Project', collapsed: false })
    expect(blocks[1].data).toMatchObject({ marker: 'bullet', depth: 1, content: 'child' })
    expect(blocks[2].data).toEqual({ marker: 'toggle', depth: 0, content: 'Later', collapsed: true })
    expect(roundTrip(markdown)).toBe('- ▾ Project\n  - child\n- ▸ Later\n  - child')
  })

  it('maps task lists to checklist items', () => {
    const blocks = markdownToBlocks('- [x] done\n- [ ] todo')
    expect(blocks.map((block) => block.type)).toEqual(['list-item', 'list-item'])
    expect(blocks[0].data).toEqual({ marker: 'check', depth: 0, content: 'done', checked: true })
    expect(blocks[1].data).toEqual({ marker: 'check', depth: 0, content: 'todo', checked: false })
  })

  it('maps blockquote, code, table, thematic break, image', () => {
    expect(blockTypes('> quote')).toEqual(['quote'])
    expect(blockTypes('```js\nconst x = 1\n```')).toEqual(['code'])
    expect(blockTypes('| a | b |\n| --- | --- |\n| 1 | 2 |')).toEqual(['table'])
    expect(blockTypes('---')).toEqual(['delimiter'])
    expect(blockTypes('![alt](/img.png)')).toEqual(['image'])
  })

  it('maps mermaid/excalidraw/math fences to distinct block types', () => {
    expect(blockTypes('```mermaid\ngraph TD; A-->B;\n```')).toEqual(['mermaid'])
    expect(blockTypes('```excalidraw\n{"elements":[]}\n```')).toEqual(['excalidraw'])
    expect(blockTypes('```math\ne = mc^2\n```')).toEqual(['math'])
    const data = markdownToBlocks('```mermaid\ngraph TD; A-->B;\n```')[0].data
    expect(data).toEqual({ code: 'graph TD; A-->B;', lang: 'mermaid' })
  })

  it('raw fallback for unsupported constructs (H4+, raw HTML)', () => {
    expect(blockTypes('#### deep')).toEqual(['rawMarkdown'])
    expect(blockTypes('<div>html</div>')).toEqual(['rawMarkdown'])
    const blocks = markdownToBlocks('#### deep heading')
    expect(blocks[0].data.source).toBe('#### deep heading')
  })
})

describe('round-trips (parse → serialize → parse equality)', () => {
  it('plain paragraph', () => {
    roundTrip('hello world')
  })

  it('inline formatting survives', () => {
    roundTrip('a **bold** and *italic* and ~~strike~~ and `code` mix')
  })

  it('headings H1–H3', () => {
    roundTrip('# Title\n\n## Section\n\n### Sub')
  })

  it('nested bullet list (3 levels) — the original bug', () => {
    roundTrip('- top\n  - mid\n    - leaf\n- second top')
  })

  it('ordered nested list', () => {
    roundTrip('1. one\n   1. one-one\n   2. one-two\n2. two')
  })

  it('nested content under ordered markers indents by marker width', () => {
    const out = roundTrip('1. one\n   1. one-one\n2. two')
    const lines = out.split('\n')
    expect(lines[1]).toMatch(/^   \d+\. one-one$/)
  })

  it('mixed ordered/unordered nesting keeps content, depth, and per-level styles', () => {
    const blocks = markdownToBlocks('1. one\n   - bullet under ordered\n     1. deep')
    expect(blocks.map((block) => block.type)).toEqual(['list-item', 'list-item', 'list-item'])
    const out = blocksToMarkdown(blocks)
    const lines = out.split('\n')
    expect(lines[0]).toBe('1. one')
    expect(lines[1]).toBe('   - bullet under ordered')
    expect(lines[2]).toBe('     1. deep')
  })

  it('task list with checked states', () => {
    roundTrip('- [x] done\n- [ ] todo')
  })

  it('nested task list', () => {
    roundTrip('- [x] parent\n  - [ ] child\n    - [x] grandchild\n- [ ] second')
  })

  it('quote', () => {
    roundTrip('> wisdom\n> more wisdom')
  })

  it('fenced code with language', () => {
    roundTrip('```js\nconst x = {a: 1}\n```')
  })

  it('mermaid block round-trips', () => {
    roundTrip('```mermaid\ngraph TD; A-->B; B-->C;\n```')
  })

  it('carries block indentation on a marker line', () => {
    const markdown = '<!-- flow-indent: 2 -->\n\n| a | b |\n| --- | --- |\n| 1 | 2 |'
    const blocks = markdownToBlocks(markdown)

    expect(blocks).toHaveLength(1)
    expect(blocks[0].type).toBe('table')
    expect(blocks[0].tunes).toEqual({ flowIndent: { indent: 2 } })

    const serialized = blocksToMarkdown(blocks)
    expect(serialized.startsWith('<!-- flow-indent: 2 -->\n')).toBe(true)
    expect(markdownToBlocks(serialized)).toEqual(blocks)
  })

  it('applies an indent marker to the next block only, clamped', () => {
    const blocks = markdownToBlocks('<!-- flow-indent: 99 -->\n\nfirst\n\nsecond')

    expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'paragraph'])
    expect(blocks[0].tunes).toEqual({ flowIndent: { indent: 6 } })
    expect(blocks[1].tunes).toBeUndefined()
  })

  it('never writes an indent marker for a list item', () => {
    const blocks: FlowBlock[] = [{
      type: 'list-item',
      data: { marker: 'bullet', depth: 0, content: 'item' },
      tunes: { flowIndent: { indent: 3 } },
    }]

    expect(blocksToMarkdown(blocks)).toBe('- item')
  })

  it('carries an image width on a marker line', () => {
    const markdown = '<!-- flow-image-width: 60 -->\n\n![alt](https://example.com/a.png)'
    const blocks = markdownToBlocks(markdown)

    expect(blocks).toHaveLength(1)
    expect(blocks[0].type).toBe('image')
    expect(blocks[0].tunes).toEqual({ flowImageSize: { width: 60 } })

    const serialized = blocksToMarkdown(blocks)
    expect(serialized.startsWith('<!-- flow-image-width: 60 -->\n')).toBe(true)
    expect(markdownToBlocks(serialized)).toEqual(blocks)
  })

  it('clamps an image width marker and ignores it before a non-image block', () => {
    const image = markdownToBlocks('<!-- flow-image-width: 250 -->\n\n![alt](https://example.com/a.png)')
    expect(image[0].tunes).toEqual({ flowImageSize: { width: 100 } })

    const paragraph = markdownToBlocks('<!-- flow-image-width: 60 -->\n\ntext')
    expect(paragraph[0].tunes).toBeUndefined()
  })

  it('carries image alignment on a marker line', () => {
    const markdown = '<!-- flow-image-align: center -->\n\n![alt](https://example.com/a.png)'
    const blocks = markdownToBlocks(markdown)

    expect(blocks[0].type).toBe('image')
    expect(blocks[0].tunes).toEqual({ flowImageSize: { align: 'center' } })

    const serialized = blocksToMarkdown(blocks)
    expect(serialized.startsWith('<!-- flow-image-align: center -->\n')).toBe(true)
    expect(markdownToBlocks(serialized)).toEqual(blocks)
  })

  it('writes no alignment marker for a left-aligned image and ignores an align marker before text', () => {
    const blocks: FlowBlock[] = [{
      type: 'image',
      data: { file: { url: '/x.png' }, caption: 'x' },
      tunes: { flowImageSize: { align: 'left' } },
    }]
    expect(blocksToMarkdown(blocks)).toBe('![x](/x.png)')

    const paragraph = markdownToBlocks('<!-- flow-image-align: full -->\n\ntext')
    expect(paragraph[0].tunes).toBeUndefined()
  })

  it('writes all three markers when an image is indented, resized and centered', () => {
    const blocks: FlowBlock[] = [{
      type: 'image',
      data: { file: { url: '/x.png' }, caption: 'x' },
      tunes: { flowIndent: { indent: 2 }, flowImageSize: { width: 40, align: 'center' } },
    }]

    expect(blocksToMarkdown(blocks)).toBe(
      '<!-- flow-indent: 2 -->\n<!-- flow-image-width: 40 -->\n<!-- flow-image-align: center -->\n![x](/x.png)',
    )
    expect(markdownToBlocks(blocksToMarkdown(blocks))).toEqual(blocks)
  })

  it('writes both markers when an image is indented and resized', () => {
    const blocks: FlowBlock[] = [{
      type: 'image',
      data: { file: { url: '/x.png' }, caption: 'x' },
      tunes: { flowIndent: { indent: 2 }, flowImageSize: { width: 40 } },
    }]

    expect(blocksToMarkdown(blocks)).toBe(
      '<!-- flow-indent: 2 -->\n<!-- flow-image-width: 40 -->\n![x](/x.png)',
    )
    expect(markdownToBlocks(blocksToMarkdown(blocks))).toEqual(blocks)
  })

  it('excalidraw block round-trips', () => {
    roundTrip('```excalidraw\n{"elements":[],"files":{}}\n```')
  })

  it('math block round-trips', () => {
    roundTrip('```math\n\\frac{a}{b} + c\n```')
  })

  it('code containing backticks picks a safe fence', () => {
    roundTrip('````\ncode with ``` fence inside\n````')
  })

  it('table', () => {
    roundTrip('| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |')
  })

  it('delimiter', () => {
    roundTrip('---')
  })

  it('flow reference, date, and asset links pass through', () => {
    roundTrip('See [Design](#flow-reference?target=doc1&token=abc) and [2026-09-19](#flow-date?date=2026-09-19) and [pdf](/api/files?path=assets%2Fx.pdf)')
  })

  it('image paragraph', () => {
    roundTrip('![alt text](/api/files?path=assets%2Fpic.png)')
    // The image tool renders only from `file.url` and reads the alt text as
    // `caption`, so the parse direction emits that shape.
    const data = markdownToBlocks('![alt text](/x.png)')[0].data
    expect(data).toEqual({ file: { url: '/x.png' }, caption: 'alt text' })
  })

  it('raw fallback slices survive verbatim', () => {
    const md = '#### custom heading\n\npara\n\n<div>raw</div>'
    const blocks = markdownToBlocks(md)
    const out = blocksToMarkdown(blocks)
    expect(parseNormalized(out)).toEqual(parseNormalized(md))
    // And the raw slices are byte-identical
    expect(out).toContain('#### custom heading')
    expect(out).toContain('<div>raw</div>')
  })

  it('full realistic document', () => {
    roundTrip(
      [
        '# Design note',
        '',
        'Intro with **bold** and a [link](https://example.com).',
        '',
        '## Goals',
        '',
        '- first',
        '  - nested',
        '    - deeper',
        '- second',
        '',
        '### Steps',
        '',
        '1. do this',
        '2. then that',
        '',
        '- [x] shipped',
        '- [ ] pending',
        '',
        '> a quote',
        '',
        '```mermaid',
        'graph TD; A-->B;',
        '```',
        '',
        '| col | val |',
        '| --- | --- |',
        '| x | 1 |',
        '',
        '---',
      ].join('\n'),
    )
  })
})

describe('edge cases', () => {
  it('blocksToMarkdown of empty array yields empty string', () => {
    expect(blocksToMarkdown([])).toBe('')
  })

  it('unknown block types are skipped on serialize', () => {
    const mystery: FlowBlock[] = [{ type: 'futureTool', data: {} }]
    expect(blocksToMarkdown(mystery)).toBe('')
  })

  it('image block serializes back', () => {
    // The tool's own shape, plus the flat shape older blocks carry.
    expect(blocksToMarkdown([{ type: 'image', data: { file: { url: '/x.png' }, caption: 'shot' } }]))
      .toBe('![shot](/x.png)')
    expect(blocksToMarkdown([{ type: 'image', data: { url: '/x.png' } }])).toBe('![image](/x.png)')
    expect(blocksToMarkdown([{ type: 'image', data: { url: '/x.png', alt: 'legacy' } }])).toBe('![legacy](/x.png)')
    // An image with no url would export as an empty link, so it is dropped.
    expect(blocksToMarkdown([{ type: 'image', data: { file: { url: '' } } }])).toBe('')
  })

  it('delimiter serializes to ---', () => {
    expect(blocksToMarkdown([{ type: 'delimiter', data: {} }])).toBe('---')
  })

  it('null/undefined blocks input is safe', () => {
    expect(blocksToMarkdown(undefined as never)).toBe('')
  })
})

describe('embed blocks (attachment, PDF, command)', () => {
  const assetHref = '/api/files?path=assets%2Freport.pdf'

  it('promotes a paragraph whose only child is an asset link to an attachment block', () => {
    const blocks = markdownToBlocks('[budget](/api/files?path=assets%2Fbudget.xlsx)')
    expect(blocks).toEqual([
      {
        type: 'attachment',
        data: { file: { url: '/api/files?path=assets%2Fbudget.xlsx', name: 'budget', extension: 'xlsx' } },
      },
    ])
  })

  it('promotes a .pdf asset link to a PDF reader block', () => {
    const blocks = markdownToBlocks(`[q3 report](${assetHref})`)
    expect(blocks).toEqual([
      { type: 'pdf', data: { url: assetHref, name: 'q3 report' } },
    ])
  })

  it('recognises the .pdf extension case-insensitively', () => {
    expect(blockTypes('[r](/api/files?path=docs%2FR.PDF)')).toEqual(['pdf'])
  })

  it('leaves an asset link with surrounding text as a paragraph', () => {
    expect(blockTypes(`see [the report](${assetHref}) for details`)).toEqual(['paragraph'])
  })

  it('leaves a non-asset link paragraph alone', () => {
    expect(blockTypes('[docs](https://example.com/docs)')).toEqual(['paragraph'])
  })

  it('does not promote a link whose label carries inline formatting', () => {
    expect(blockTypes(`[**bold**](${assetHref})`)).toEqual(['paragraph'])
  })

  it('does not promote a link whose label contains brackets', () => {
    expect(blockTypes(`[a]b](${assetHref})`)).toEqual(['paragraph'])
  })

  it('does not promote an /api/files link with no path', () => {
    expect(blockTypes('[x](/api/files)')).toEqual(['paragraph'])
  })

  it('parses a flow-command fence with and without a pinned task', () => {
    expect(markdownToBlocks('```flow-command\ncmd\n\nbuild\n```')[0]).toEqual({
      type: 'command',
      data: { documentId: 'cmd', task: 'build' },
    })
    expect(markdownToBlocks('```flow-command\ncmd\n```')[0]).toEqual({
      type: 'command',
      data: { documentId: 'cmd' },
    })
  })

  it('keeps an empty flow-command fence as a code block', () => {
    const blocks = markdownToBlocks('```flow-command\n\n```')
    expect(blocks[0].type).toBe('code')
  })

  it('keeps an unrelated fence language as a code block', () => {
    expect(blockTypes('```python\nprint(1)\n```')).toEqual(['code'])
  })

  it('serializes each embed block to its canonical markdown', () => {
    expect(
      blocksToMarkdown([
        { type: 'attachment', data: { file: { url: '/api/files?path=a%2Fb.zip', name: 'b' } } },
      ]),
    ).toBe('[b](/api/files?path=a%2Fb.zip)')
    expect(blocksToMarkdown([{ type: 'pdf', data: { url: assetHref, name: 'q3 report' } }]))
      .toBe(`[q3 report](${assetHref})`)
    expect(blocksToMarkdown([{ type: 'command', data: { documentId: 'cmd', task: 'build' } }]))
      .toBe('```flow-command\ncmd\nbuild\n```')
    expect(blocksToMarkdown([{ type: 'command', data: { documentId: 'cmd' } }]))
      .toBe('```flow-command\ncmd\n```')
  })

  it('drops an embed block with no target instead of emitting broken markdown', () => {
    expect(blocksToMarkdown([{ type: 'attachment', data: {} }])).toBe('')
    expect(blocksToMarkdown([{ type: 'attachment', data: { file: { name: 'b' } } }])).toBe('')
    expect(blocksToMarkdown([{ type: 'pdf', data: {} }])).toBe('')
    expect(blocksToMarkdown([{ type: 'command', data: {} }])).toBe('')
  })

  it('round-trips each embed construct to the same AST', () => {
    roundTrip('[budget](/api/files?path=assets%2Fbudget.xlsx)')
    roundTrip(`[q3 report](${assetHref})`)
    roundTrip('```flow-command\ncmd\n```')
    roundTrip('```flow-command\ncmd\nbuild\n```')
  })

  it('round-trips embed blocks through parse → serialize → parse as a fixed point', () => {
    const markdown = [
      '[budget](/api/files?path=assets%2Fbudget.xlsx)',
      '',
      `[q3 report](${assetHref})`,
      '',
      '```flow-command\ncmd\nbuild\n```',
    ].join('\n')
    const first = markdownToBlocks(markdown)
    const serialized = blocksToMarkdown(first)
    expect(markdownToBlocks(serialized)).toEqual(first)
    expect(blocksToMarkdown(markdownToBlocks(serialized))).toBe(serialized)
  })

  it('keeps unknown fence languages lossless through the raw fallback', () => {
    expect(blockTypes('```mystery\npayload\n```')).toEqual(['code'])
  })
})

describe('pictures inside list items', () => {
  it('keeps an inline image in the item that holds it', () => {
    const markdown = '- Text ![pic](/a.png)'
    const blocks = markdownToBlocks(markdown)

    expect(blocks).toHaveLength(1)
    expect(blocks[0].type).toBe('list-item')
    expect(blocks[0].data.content).toBe('Text <img src="/a.png" alt="pic">')
    expect(blocksToMarkdown(blocks).trimEnd()).toBe(markdown)
  })

  it('serializes an image held by an item and parses it back', () => {
    const blocks: FlowBlock[] = [{
      type: 'list-item',
      data: { marker: 'bullet', depth: 0, content: '<img src="/b.png" alt="b">' },
    }]

    expect(blocksToMarkdown(blocks).trimEnd()).toBe('- ![b](/b.png)')
    expect(markdownToBlocks(blocksToMarkdown(blocks))[0]).toEqual(blocks[0])
  })

  it('keeps the width of a picture that was resized inside the item', () => {
    const blocks: FlowBlock[] = [{
      type: 'list-item',
      data: {
        marker: 'bullet',
        depth: 0,
        content: 'Text <img src="/b.png" alt="b" style="width: 40%">',
      },
    }]

    // Markdown's image form has no width, so a resized inline picture travels
    // as raw inline HTML.
    const markdown = '- Text <img src="/b.png" alt="b" style="width: 40%">'
    expect(blocksToMarkdown(blocks).trimEnd()).toBe(markdown)
    expect(markdownToBlocks(markdown)[0]).toEqual(blocks[0])
  })

  it('keeps the reader state of a PDF block on its own marker line', () => {
    const markdown = [
      '<!-- flow-pdf: {"height":640,"highlights":[{"color":"green","id":"a1","note":"why","page":2,' +
        '"rects":[{"h":0.02,"w":0.3,"x":0.1,"y":0.2}],"text":"hello"}],"zoom":125} -->',
      '[report.pdf](/api/files?path=report.pdf)',
    ].join('\n')

    const blocks = markdownToBlocks(markdown)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].type).toBe('pdf')
    expect(blocks[0].data).toMatchObject({ zoom: 125, height: 640 })
    expect(blocks[0].data.highlights).toEqual([
      expect.objectContaining({ id: 'a1', page: 2, color: 'green', note: 'why' }),
    ])
    expect(blocksToMarkdown(blocks).trimEnd()).toBe(markdown)
  })

  it('leaves an inline image with a foreign style as literal text', () => {
    const blocks = markdownToBlocks('- Text <img src="/b.png" alt="b" style="border: 1px solid red">')

    expect(blocks[0].data.content).toContain('&lt;img')
  })
})

describe('per-item list markers', () => {
  it('keeps a merged Markdown list mixed: bullets, tasks, toggles', () => {
    const blocks = markdownToBlocks('- alpha\n- beta\n\n- [ ] task\n- [x] done\n\n- ▾ toggle\n  - child')
    expect(blocks.map((block) => [block.data.marker, block.data.content, block.data.depth])).toEqual([
      ['bullet', 'alpha', 0],
      ['bullet', 'beta', 0],
      ['check', 'task', 0],
      ['check', 'done', 0],
      ['toggle', 'toggle', 0],
      ['bullet', 'child', 1],
    ])
  })

  it('parses a nested ordered list below a bullet item as ordered', () => {
    const blocks = markdownToBlocks('- parent\n  1. first\n  2. second')
    expect(blocks.map((block) => block.data.marker)).toEqual(['bullet', 'ordered', 'ordered'])
    expect(blocks[1].data.depth).toBe(1)
  })
})
