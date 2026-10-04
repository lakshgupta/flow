import { describe, expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'

import { escapeHTML, htmlInlineToMarkdown, mdastInlineChildrenToHTML } from './inlineMarkdown'

const parser = unified().use(remarkParse).use(remarkGfm)

/** Parse a markdown inline string and convert to the Editor.js HTML fragment. */
function inlineToHTML(markdown: string): string {
  // parse() returns a root whose child is a paragraph; inline conversion
  // operates on the paragraph's children.
  const root = parser.parse(markdown)
  const paragraph = root.children[0] as unknown as { children: never[] }
  return mdastInlineChildrenToHTML(paragraph.children)
}

describe('escapeHTML', () => {
  it('escapes HTML-significant characters', () => {
    expect(escapeHTML('a < b & c > d')).toBe('a &lt; b &amp; c &gt; d')
  })
})

describe('markdown inline → HTML fragment', () => {
  it('plain text passes through escaped', () => {
    expect(inlineToHTML('hello world')).toBe('hello world')
  })

  it('bold', () => {
    expect(inlineToHTML('a **bold** b')).toBe('a <b>bold</b> b')
  })

  it('italic', () => {
    expect(inlineToHTML('a *italic* b')).toBe('a <i>italic</i> b')
  })

  it('strikethrough (gfm)', () => {
    expect(inlineToHTML('a ~~gone~~ b')).toBe('a <s>gone</s> b')
  })

  it('inline code', () => {
    expect(inlineToHTML('a `code *here*` b')).toBe('a <code>code *here*</code> b')
  })

  it('links', () => {
    expect(inlineToHTML('see [docs](https://example.com) now'))
      .toBe('see <a href="https://example.com">docs</a> now')
  })

  it('flow reference/date/asset links pass through as plain links', () => {
    expect(inlineToHTML('[Design](#flow-reference?target=doc1&token=x)'))
      .toBe('<a href="#flow-reference?target=doc1&amp;token=x">Design</a>')
    expect(inlineToHTML('[2026-09-19](#flow-date?date=2026-09-19)'))
      .toBe('<a href="#flow-date?date=2026-09-19">2026-09-19</a>')
  })

  it('nested emphasis inside bold', () => {
    expect(inlineToHTML('**bold *nested* end**')).toBe('<b>bold <i>nested</i> end</b>')
  })

  it('hard break', () => {
    expect(inlineToHTML('line one  \nline two')).toBe('line one<br>line two')
  })

  it('highlight and colour spans pass through as raw inline HTML', () => {
    expect(inlineToHTML('<mark>hot</mark>')).toBe('<mark>hot</mark>')
    expect(inlineToHTML('<mark>**bold**</mark>')).toBe('<mark><b>bold</b></mark>')
    expect(inlineToHTML('<span style="color: var(--flow-ink-red)">hot</span>'))
      .toBe('<span style="color: var(--flow-ink-red)">hot</span>')
  })

  it('escapes raw inline HTML the editor does not produce', () => {
    expect(inlineToHTML('a <b>x</b> c')).toBe('a &lt;b&gt;x&lt;/b&gt; c')
    expect(inlineToHTML('a <span>b</span> c')).toBe('a &lt;span&gt;b&lt;/span&gt; c')
    expect(inlineToHTML('<span style="color: red">next</span>')).toBe('&lt;span style="color: red"&gt;next&lt;/span&gt;')
    // An orphan closing tag stays literal: as a tag the browser would drop it.
    expect(inlineToHTML('a <mark>b</mark></span> c')).toBe('a <mark>b</mark>&lt;/span&gt; c')
  })

  it('normalises a mark that carries attributes the codec does not own', () => {
    // Highlight is a boolean mark, so the attribute is dropped rather than the
    // whole highlight becoming literal text.
    expect(inlineToHTML('<mark class="x">next</mark>')).toBe('<mark>next</mark>')
    expect(htmlInlineToMarkdown('<mark class="x">next</mark>')).toBe('<mark>next</mark>')
  })
})

describe('HTML fragment → markdown inline', () => {
  it('plain text passes through', () => {
    expect(htmlInlineToMarkdown('hello world')).toBe('hello world')
  })

  it('bold, italic, strike, code', () => {
    expect(htmlInlineToMarkdown('a <b>b</b> <i>i</i> <s>s</s> <code>c</code>'))
      .toBe('a **b** *i* ~~s~~ `c`')
  })

  it('links round-trip', () => {
    expect(htmlInlineToMarkdown('see <a href="https://example.com">docs</a> now'))
      .toBe('see [docs](https://example.com) now')
  })

  it('br becomes a markdown hard break', () => {
    expect(htmlInlineToMarkdown('one<br>two')).toBe('one  \ntwo')
  })

  it('unknown tags unwrap to text', () => {
    expect(htmlInlineToMarkdown('a <span class="x">b</span> c')).toBe('a b c')
    expect(htmlInlineToMarkdown('a <span>b</span> c')).toBe('a b c')
  })

  it('keeps highlight and colour spans as raw inline HTML', () => {
    expect(htmlInlineToMarkdown('a <mark>hot</mark> b')).toBe('a <mark>hot</mark> b')
    expect(htmlInlineToMarkdown('<mark><b>bold</b></mark>')).toBe('<mark>**bold**</mark>')
    expect(htmlInlineToMarkdown('<span style="color: var(--flow-ink-teal)">cool</span>'))
      .toBe('<span style="color: var(--flow-ink-teal)">cool</span>')
  })

  it('keeps the mark but drops its attributes', () => {
    expect(htmlInlineToMarkdown('<mark class="x">hot</mark>')).toBe('<mark>hot</mark>')
  })

  it('keeps only the colour declaration of a span, and unwraps a non-ink colour', () => {
    expect(htmlInlineToMarkdown('<span style="color: var(--flow-ink-red); font-weight: bold">hot</span>'))
      .toBe('<span style="color: var(--flow-ink-red)">hot</span>')
    expect(htmlInlineToMarkdown('<span style="color: red">hot</span>')).toBe('hot')
  })

  it('whitespace inside emphasis is trimmed outside the markers', () => {
    expect(htmlInlineToMarkdown('foo <b> bar </b> baz')).toBe('foo **bar** baz')
  })
})

describe('round trip', () => {
  const cases = [
    'plain text',
    'a **bold** and *italic* and ~~strike~~ and `code`',
    'link [docs](https://example.com) and [ref](#flow-reference?target=d1&token=t)',
    '**bold with *nested italic* inside**',
    'multi  \nline with break',
    '<mark>hot</mark> and <span style="color: var(--flow-ink-violet)">cool</span>',
    '<span style="color: var(--flow-ink-teal)">see <mark>this</mark></span> now',
  ]
  for (const source of cases) {
    it(`round-trips: ${source}`, () => {
      const html = inlineToHTML(source)
      const backToMarkdown = htmlInlineToMarkdown(html)
      const html2 = inlineToHTML(backToMarkdown)
      // Normalize HTML produced either direction and compare — the markdown
      // may differ in marker flavor (e.g. _ vs *) but rendered HTML must match.
      expect(html2).toBe(html)
    })
  }
})
