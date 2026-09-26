/**
 * Inline markdown ↔ HTML conversion for Editor.js block text fields.
 *
 * Editor.js stores inline content in block data as HTML fragments (e.g.
 * `Hello <b>world</b>`) because its paragraph-style tools are contenteditable.
 * Our storage format is markdown, so the codec needs a deterministic, small
 * converter between markdown inline spans and exactly the HTML vocabulary
 * Editor.js produces:
 *
 *   markdown            HTML
 *   --------            ----
 *   **x** / __x__   →   <b>x</b>
 *   *x* / _x_       →   <i>x</i>
 *   ~~x~~           →   <s>x</s>
 *   `x`             →   <code>x</code>
 *   [t](href)       →   <a href="...">t</a>
 *   hard break      →   <br>
 *
 * Flow-specific links (wiki-style references, dates, assets) are ordinary
 * markdown links with special hrefs, so they pass through as plain <a> tags
 * and are interpreted by the editor shell / click handlers — no special
 * inline node types are needed here.
 *
 * This is the scoped HTML→markdown converter for editor content: it only ever
 * sees the tags above, which keeps conversion deterministic.
 */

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

/** Convert an mdast inline node tree into the HTML fragment Editor.js stores. */
export function mdastInlineToHTML(node: MdastInlineNode): string {
  switch (node.type) {
    case 'text':
      return escapeHTML(node.value ?? '')
    case 'break':
      // Markdown hard break (two trailing spaces or backslash) → <br>.
      return '<br>'
    case 'strong':
      return `<b>${inlineChildren(node)}</b>`
    case 'emphasis':
      return `<i>${inlineChildren(node)}</i>`
    case 'delete':
      return `<s>${inlineChildren(node)}</s>`
    case 'inlineCode':
      // Code spans escape their content verbatim; no nested formatting.
      return `<code>${escapeHTML(node.value ?? '')}</code>`
    case 'link': {
      // Escape & and " so the fragment is valid both as innerHTML and when
      // re-serialized by contenteditable (getAttribute returns the decoded
      // value, so the markdown round-trip is stable).
      const href = (node.url ?? '').replace(/&/g, '&amp;').replace(/"/g, '%22')
      return `<a href="${href}">${inlineChildren(node)}</a>`
    }
    default:
      // Unknown inline node: fall back to its text content so nothing is
      // silently dropped (callers can also reject the whole block earlier).
      return escapeHTML(inlineTextValue(node))
  }
}

function inlineChildren(node: MdastInlineNode): string {
  return (node.children ?? []).map(mdastInlineToHTML).join('')
}

function inlineTextValue(node: MdastInlineNode): string {
  if (typeof node.value === 'string') return node.value
  return (node.children ?? []).map(inlineTextValue).join('')
}

/** Render a list of mdast inline nodes (a paragraph's children) to HTML. */
export function mdastInlineChildrenToHTML(children: MdastInlineNode[] | undefined): string {
  return (children ?? []).map(mdastInlineToHTML).join('')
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
 * into markdown inline spans. Only the tags in TAG_TO_MARKDOWN plus
 * `a`, `br`, and plain text are recognized; anything else is unwrapped to
 * its text content (matching how Editor.js sanitizes unknown tags anyway).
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
