/**
 * Inline markdown ↔ HTML conversion for Editor.js block text fields.
 *
 * Editor.js stores inline content in block data as HTML fragments (e.g.
 * `Hello <b>world</b>`) because its paragraph-style tools are contenteditable.
 * Our storage format is markdown, so the codec needs a deterministic, small
 * converter between markdown inline spans and exactly the HTML vocabulary
 * Editor.js produces:
 *
 *   markdown                     HTML
 *   --------                     ----
 *   **x** / __x__            →   <b>x</b>
 *   *x* / _x_                →   <i>x</i>
 *   ~~x~~                    →   <s>x</s>
 *   `x`                      →   <code>x</code>
 *   [t](href)                →   <a href="...">t</a>
 *   <mark>x</mark>           →   <mark>x</mark>
 *   <span style="color: …"> →   <span style="color: …">
 *   hard break               →   <br>
 *
 * `<mark>` and a colour `<span>` are the only **raw inline HTML** the codec
 * passes through, because the inline toolbar's highlight / text-colour tools
 * produce exactly those two forms (see docs/architecture.md). Everything else
 * keeps the established behaviour — unwrapped HTML→markdown, escaped
 * markdown→HTML — so a document that contains ordinary inline HTML still reads
 * as literal text instead of being injected into the editor.
 *
 * Closing tags are only passed through when their opening tag was, which keeps
 * an orphan `</span>` literal (`&lt;/span&gt;`): as a tag the browser would drop
 * it, and the document would lose text on the next round-trip.
 *
 * Flow-specific links (wiki-style references, dates, assets) are ordinary
 * markdown links with special hrefs, so they pass through as plain <a> tags
 * and are interpreted by the editor shell / click handlers — no special
 * inline node types are needed here.
 *
 * This is the scoped HTML→markdown converter for editor content: it only ever
 * sees the tags above, which keeps conversion deterministic.
 */

import { inkColorFromStyle, isInkColorValue, isInkStyle } from '../lib/editorInkPalette'
import { inlineImageHTML, parseInlineImageTag, parseInlineImageWidth } from './imageWidth'

/** Inline markdown AST node (subset of mdast phrasing content we map). */
type MdastInlineNode = {
  type: string
  value?: string
  url?: string
  alt?: string | null
  children?: MdastInlineNode[]
  checked?: boolean | null
  lang?: string | null
  meta?: string | null
}

/** Escape a plain-text run for safe use as innerHTML content. */
export function escapeHTML(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Raw inline tags currently open, so a closing tag is only passed through when
 * its opening tag was (see `allowedRawInlineHTML`). Shared by every node of one
 * inline run.
 */
export interface RawInlineState {
  open: string[]
}

/**
 * Tag shape of a raw inline fragment: optional slash, name, attributes, optional
 * self-closing slash. Attributes are validated per tag, not parsed generically.
 */
const RAW_TAG_PATTERN = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^>]*)?)\s*(\/?)>$/

/** The value of an attributes string that is exactly one quoted `style`. */
function soleStyleAttribute(attributes: string): string | null {
  const match = /^style\s*=\s*("([^"]*)"|'([^']*)')$/.exec(attributes.trim())
  if (!match) return null
  return match[2] ?? match[3] ?? ''
}

/**
 * The raw inline HTML forms the codec passes through, or null when the fragment
 * must be escaped. Returns the canonical spelling of an allowed tag.
 */
function allowedRawInlineHTML(value: string, state: RawInlineState): string | null {
  const match = RAW_TAG_PATTERN.exec(value.trim())
  if (!match) return null
  const [, closing, rawName, rawAttributes] = match
  const name = rawName.toLowerCase()

  if (closing === '/') {
    const index = state.open.lastIndexOf(name)
    if (index < 0) return null
    state.open.splice(index, 1)
    return `</${name}>`
  }

  // A picture that was resized inside a block's text carries its width in
  // inline HTML, because markdown's `![alt](url)` has none (see imageWidth).
  if (name === 'img') {
    return parseInlineImageTag(rawAttributes)
  }

  if (name === 'mark') {
    // Highlight is a boolean mark: attributes are not part of the codec's
    // vocabulary, so they are dropped rather than making the tag literal text.
    state.open.push('mark')
    return '<mark>'
  }

  if (name === 'u') {
    // Underline travels as raw inline HTML, like highlight.
    state.open.push('u')
    return '<u>'
  }

  if (name === 'span') {
    const style = soleStyleAttribute(rawAttributes)
    if (style === null || !isInkStyle(style)) return null
    state.open.push('span')
    return `<span style="color: ${inkColorFromStyle(style)}">`
  }

  return null
}

/** Convert an mdast inline node tree into the HTML fragment Editor.js stores. */
export function mdastInlineToHTML(node: MdastInlineNode, state: RawInlineState = { open: [] }): string {
  switch (node.type) {
    case 'text':
      return escapeHTML(node.value ?? '')
    case 'break':
      // Markdown hard break (two trailing spaces or backslash) → <br>.
      return '<br>'
    case 'strong':
      return `<b>${inlineChildren(node, state)}</b>`
    case 'emphasis':
      return `<i>${inlineChildren(node, state)}</i>`
    case 'delete':
      return `<s>${inlineChildren(node, state)}</s>`
    case 'inlineCode':
      // Code spans escape their content verbatim; no nested formatting.
      return `<code>${escapeHTML(node.value ?? '')}</code>`
    case 'image': {
      // An image inside an item's text (a picture nested in a list item) is
      // part of that text, so it stays inline markdown there.
      const src = (node.url ?? '').replace(/&/g, '&amp;').replace(/"/g, '%22')
      return `<img src="${src}" alt="${escapeHTML(node.alt ?? '')}">`
    }
    case 'link': {
      // Escape & and " so the fragment is valid both as innerHTML and when
      // re-serialized by contenteditable (getAttribute returns the decoded
      // value, so the markdown round-trip is stable).
      const href = (node.url ?? '').replace(/&/g, '&amp;').replace(/"/g, '%22')
      return `<a href="${href}">${inlineChildren(node, state)}</a>`
    }
    case 'html':
      // Raw inline HTML: only the two forms the editor itself writes survive;
      // anything else is escaped so it cannot inject markup into the editor.
      return allowedRawInlineHTML(node.value ?? '', state) ?? escapeHTML(node.value ?? '')
    default:
      // Unknown inline node: fall back to its text content so nothing is
      // silently dropped (callers can also reject the whole block earlier).
      return escapeHTML(inlineTextValue(node))
  }
}

function inlineChildren(node: MdastInlineNode, state: RawInlineState): string {
  return (node.children ?? []).map((child) => mdastInlineToHTML(child, state)).join('')
}

function inlineTextValue(node: MdastInlineNode): string {
  if (typeof node.value === 'string') return node.value
  return (node.children ?? []).map(inlineTextValue).join('')
}

/** Render a list of mdast inline nodes (a paragraph's children) to HTML. */
export function mdastInlineChildrenToHTML(children: MdastInlineNode[] | undefined): string {
  const state: RawInlineState = { open: [] }
  return (children ?? []).map((child) => mdastInlineToHTML(child, state)).join('')
}

// ---------------------------------------------------------------------------
// HTML fragment → markdown inline spans
// ---------------------------------------------------------------------------

/** Map an HTML tag name to its markdown wrapper, if we support it. */
const TAG_TO_MARKDOWN: Record<string, { before: string; after: string }> = {
  B: { before: '**', after: '**' },
  STRONG: { before: '**', after: '**' },
  I: { before: '*', after: '*' },
  EM: { before: '*', after: '*' },
  S: { before: '~~', after: '~~' },
  DEL: { before: '~~', after: '~~' },
  STRIKE: { before: '~~', after: '~~' },
  CODE: { before: '`', after: '`' },
}

/** True when the markdown span produced for a node must avoid adjacent
 *  whitespace collapsing the emphasis (e.g. `<b> bold </b>` → `** bold **`). */
function needsWhitespaceTrim(tagName: string): boolean {
  return tagName !== 'CODE'
}

/**
 * Convert an HTML fragment (as stored in Editor.js block text fields) back
 * into markdown inline spans. Only the tags in TAG_TO_MARKDOWN plus `a`, `br`,
 * `mark`, a flow ink `span`, and plain text are recognized; anything else -
 * including a `span` whose `style` holds no ink colour - is unwrapped to its
 * text content (matching how Editor.js sanitizes unknown tags anyway).
 */
export function htmlInlineToMarkdown(html: string): string {
  const fragment = new DOMParser().parseFromString(html, 'text/html').body
  return collapseRedundantSpaces(convertInlineNode(fragment))
}

/**
 * Collapse runs of multiple spaces that contenteditable/DOM whitespace can
 * introduce (e.g. `foo <b> bar </b> baz`). Preserves markdown semantics:
 * hard breaks (`  \n`), list/heading indentation (line-leading spaces), and
 * the inside of code spans are left untouched.
 */
function collapseRedundantSpaces(markdown: string): string {
  // Protect code spans from collapsing.
  const parts = markdown.split(/(`[^`]*`)/g)
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return part // odd indexes are code spans
      // Collapse 2+ spaces only when preceded by a non-space (not line
      // start / indentation) and not followed by a newline (hard break).
      return part.replace(/(?<=\S) {2,}(?!\n)/g, ' ')
    })
    .join('')
}

function convertInlineNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? ''
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return ''
  }
  const el = node as Element
  const tagName = el.tagName

  if (tagName === 'BR') {
    // Preserve hard breaks as markdown hard breaks (two trailing spaces).
    return '  \n'
  }

  if (tagName === 'A') {
    const href = el.getAttribute('href') ?? ''
    const label = convertChildren(el)
    return `[${label}](${href})`
  }

  // A picture nested in a list item lives in the item's own text. A resized
  // one keeps its width as raw inline HTML; markdown's image form has none.
  if (tagName === 'IMG') {
    const src = el.getAttribute('src') ?? ''
    const alt = el.getAttribute('alt') ?? ''
    const width = parseInlineImageWidth(el.getAttribute('style'))
    return width === 0 ? `![${alt}](${src})` : inlineImageHTML(src, alt, width)
  }

  // Highlight travels as raw inline HTML: markdown has no mark of its own.
  // A mark carrying attributes the codec does not own is normalised to the
  // canonical spelling rather than dropped, so a highlight cannot go missing.
  if (tagName === 'MARK') {
    return `<mark>${convertChildren(el)}</mark>`
  }

  if (tagName === 'U') {
    return `<u>${convertChildren(el)}</u>`
  }

  // A colour span is kept only when it paints a flow ink token; any other span
  // (a class, a pasted inline colour) is unwrapped like before, and every
  // declaration but the colour is dropped.
  if (tagName === 'SPAN') {
    const color = inkColorFromStyle(el.getAttribute('style'))
    if (color !== null && isInkColorValue(color)) {
      return `<span style="color: ${color}">${convertChildren(el)}</span>`
    }
    return convertChildren(el)
  }

  const wrapper = TAG_TO_MARKDOWN[tagName]
  if (wrapper) {
    let inner = convertChildren(el)
    if (needsWhitespaceTrim(tagName)) {
      // Trim spaces inside emphasis markers but keep them outside so
      // `foo<b> bar</b>` becomes `foo **bar**` rather than `foo ** bar**`.
      const leading = inner.match(/^\s+/)?.[0] ?? ''
      const trailing = inner.match(/\s+$/)?.[0] ?? ''
      inner = inner.slice(leading.length, inner.length - trailing.length)
      if (inner.length === 0) return `${leading}${trailing}`
      return `${leading}${wrapper.before}${inner}${wrapper.after}${trailing}`
    }
    if (inner.length === 0) return ''
    return `${wrapper.before}${inner}${wrapper.after}`
  }

  // Unknown container: recurse into children (unwrap).
  return convertChildren(el)
}

function convertChildren(node: Node): string {
  let out = ''
  for (const child of Array.from(node.childNodes)) {
    out += convertInlineNode(child)
  }
  return out
}
