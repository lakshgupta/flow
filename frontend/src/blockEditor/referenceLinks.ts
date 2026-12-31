/**
 * Wiki-reference resolve / de-resolve at the block-editor boundary.
 *
 * The stored form of a reference is the wiki token — `[[target]]` as plain
 * text inside a block's inline HTML. That is the only form the backend
 * understands: `internal/markdown` scans bodies with a single `[[…]]` regex,
 * so a markdown link whose href is `#flow-reference?…` would produce no
 * reference edge, no rewrite on rename and no strip on force-delete.
 *
 * The editor, however, needs a real `<a>` to show and to catch clicks. This
 * module supplies the missing pair:
 *
 *   - `resolveReferenceBlocks` runs before every `Editor.js render()`: a token
 *     that the document's `inlineReferences` resolves becomes an anchor
 *     labelled with the target title — byte-for-byte what the read-only
 *     renderer (`richText.markdownToHTML`) shows for the same token.
 *   - `unresolveReferenceBlocks` runs on every `Editor.js save()` result
 *     before it reaches `onChange` / `getBlocks()`: any flow-reference anchor
 *     carrying a `token` becomes the canonical token again.
 *
 * Because both directions are applied at the boundary, the blocks a caller
 * stores and the blocks it emits stay in the same form — load then no-op edit
 * emits deep-equal blocks, so the save gate stays quiet.
 *
 * Only fields that hold inline HTML the block sanitizer keeps are touched:
 * paragraph/header/quote `text` and a list item's `content`. Code, mermaid, raw markdown, tables and media blocks
 * are never rewritten, and tokens inside an existing link or code span stay
 * literal.
 */

import { buildFlowReferenceHref, INLINE_REFERENCE_PATTERN, parseFlowReferenceHref } from '../richText'
import type { InlineReference } from '../types'

import type { FlowBlock } from './markdownCodec'

/** Block types whose single inline-HTML field is `data.text`. */
const TEXT_FIELD_BLOCK_TYPES = new Set(['paragraph', 'header', 'quote'])


/** Rewrites one HTML fragment; returns it untouched when nothing matches. */
type HtmlTransform = (html: string) => string

/**
 * Apply `transform` to every block field that holds inline HTML, cloning only
 * the blocks (and list entries) that actually changed.
 */
function transformBlocks(blocks: FlowBlock[], transform: HtmlTransform): FlowBlock[] {
  let changed = false
  const next = blocks.map((block) => {
    const transformed = transformBlock(block, transform)
    if (transformed !== block) changed = true
    return transformed
  })
  return changed ? next : blocks
}

function transformBlock(block: FlowBlock, transform: HtmlTransform): FlowBlock {
  const data = block.data
  if (data === undefined || data === null || typeof data !== 'object') return block

  if (TEXT_FIELD_BLOCK_TYPES.has(block.type)) {
    const value = data.text
    if (typeof value !== 'string') return block
    const replaced = transform(value)
    return replaced === value ? block : { ...block, data: { ...data, text: replaced } }
  }

  if (block.type === 'list-item' && typeof data.content === 'string') {
    const replaced = transform(data.content)
    return replaced === data.content ? block : { ...block, data: { ...data, content: replaced } }
  }

  if (block.type === 'table' && Array.isArray(data.content)) {
    let changed = false
    const rows = (data.content as unknown[]).map((row) => {
      if (!Array.isArray(row)) return row
      let rowChanged = false
      const cells = row.map((cell) => {
        if (typeof cell === 'string') {
          const replaced = transform(cell)
          if (replaced !== cell) {
            changed = true
            rowChanged = true
          }
          return replaced
        }
        if (cell !== null && typeof cell === 'object') {
          const record = cell as Record<string, unknown>
          if (typeof record.html === 'string') {
            const replaced = transform(record.html)
            if (replaced !== record.html) {
              changed = true
              rowChanged = true
              return { ...record, html: replaced }
            }
          }
        }
        return cell
      })
      return rowChanged ? cells : row
    })
    return changed ? { ...block, data: { ...data, content: rows } } : block
  }

  return block
}

/**
 * Parse an HTML fragment for rewriting, returning `null` when the string can
 * contain no reference markup — the common case, and skipping it keeps the
 * original serialization byte-for-byte (no entity or tag normalization churn).
 */
function parseFragment(html: string, marker: string): HTMLElement | null {
  if (!html.includes(marker)) return null
  const container = document.createElement('div')
  container.innerHTML = html
  return container
}

/** Text nodes worth walking: outside links and code, and carrying the marker. */
function candidateTextNodes(container: HTMLElement, marker: string): Text[] {
  const nodes: Text[] = []
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node !== null) {
    const text = node as Text
    if (text.data.includes(marker)) {
      const parent = text.parentElement
      const inExcludedScope = parent !== null && parent.closest('a, code, pre') !== null
      if (!inExcludedScope) nodes.push(text)
    }
    node = walker.nextNode()
  }
  return nodes
}

/**
 * Rewrite matched tokens inside one text node, replacing it in place.
 * `makeReplacement` returns `null` to leave a match literal.
 */
function rewriteTextNode(node: Text, makeReplacement: (raw: string) => Node | null): boolean {
  const pattern = new RegExp(INLINE_REFERENCE_PATTERN.source, 'g')
  const text = node.data
  const parts: Array<string | Node> = []
  let cursor = 0
  let changed = false
  let match = pattern.exec(text)

  while (match !== null) {
    const replacement = makeReplacement(match[1])
    if (replacement !== null) {
      changed = true
      parts.push(text.slice(cursor, match.index), replacement)
      cursor = match.index + match[0].length
    }
    match = pattern.exec(text)
  }

  if (!changed) return false
  parts.push(text.slice(cursor))

  const fragment = document.createDocumentFragment()
  for (const part of parts) fragment.append(part)
  node.replaceWith(fragment)
  return true
}

/**
 * Turn resolved wiki tokens into the anchors the editor renders and clicks.
 * Unmatched tokens, existing links and code spans are left alone.
 */
type ResolvedReferenceLookup = Map<string, { href: string; title: string }>;

function buildResolvedReferenceLookup(references: InlineReference[]): ResolvedReferenceLookup {
  const byRaw: ResolvedReferenceLookup = new Map()
  for (const reference of references) {
    byRaw.set(reference.raw.trim(), {
      href: buildFlowReferenceHref(reference),
      title: reference.targetTitle,
    })
  }
  return byRaw
}

function resolveHTML(html: string, byRaw: ResolvedReferenceLookup): string {
  const container = parseFragment(html, '[[')
  if (container === null) return html

  let changed = false
  for (const node of candidateTextNodes(container, '[[')) {
    const rewritten = rewriteTextNode(node, (raw) => {
      const reference = byRaw.get(raw.trim())
      if (reference === undefined) return null
      const anchor = document.createElement('a')
      anchor.setAttribute('href', reference.href)
      anchor.textContent = reference.title
      return anchor
    })
    changed = rewritten || changed
  }

  return changed ? container.innerHTML : html
}

/**
 * Turn flow-reference anchors back into canonical wiki tokens, so the emitted
 * markdown is what the backend's reference parser reads. The label is the
 * target title (what the token renders as everywhere), so collapsing the
 * anchor loses nothing but a hand-typed override.
 */
function unresolveHTML(html: string, hrefCache: Map<string, string | null>): string {
  const container = parseFragment(html, '#flow-reference?')
  if (container === null) return html

  let changed = false
  for (const anchor of Array.from(container.querySelectorAll('a'))) {
    const href = anchor.getAttribute('href') ?? ''
    let replacement = hrefCache.get(href)
    if (replacement === undefined) {
      const parsed = parseFlowReferenceHref(href)
      replacement = parsed === null ? null : `[[${stripWrappingBrackets(parsed.token)}]]`
      hrefCache.set(href, replacement)
    }
    if (replacement === null) continue
    anchor.replaceWith(document.createTextNode(replacement))
    changed = true
  }

  return changed ? container.innerHTML : html
}

/** A token may already be written as `[[raw]]`; never double-wrap it. */
function stripWrappingBrackets(token: string): string {
  const match = /^\[\[([\s\S]+)\]\]$/.exec(token.trim())
  return (match?.[1] ?? token).trim()
}

/** Resolve wiki tokens in every linkable block field (render path). */
export function resolveReferenceBlocks(
  blocks: FlowBlock[],
  inlineReferences?: InlineReference[],
): FlowBlock[] {
  if (inlineReferences === undefined || inlineReferences.length === 0) return blocks
  const byRaw = buildResolvedReferenceLookup(inlineReferences)
  return transformBlocks(blocks, (html) => resolveHTML(html, byRaw))
}

/** Restore canonical wiki tokens from flow-reference anchors (save path). */
export function unresolveReferenceBlocks(blocks: FlowBlock[]): FlowBlock[] {
  const hrefCache = new Map<string, string | null>()
  return transformBlocks(blocks, (html) => unresolveHTML(html, hrefCache))
}
