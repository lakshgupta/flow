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
 * paragraph/header/quote `text`, nested-list `content` and checklist `text`
 * items (recursively). Code, mermaid, raw markdown, tables and media blocks
 * are never rewritten, and tokens inside an existing link or code span stay
 * literal.
 */

import { buildFlowReferenceHref, INLINE_REFERENCE_PATTERN, parseFlowReferenceHref } from '../richText'
import type { InlineReference } from '../types'

import type { FlowBlock } from './markdownCodec'

/** Block types whose single inline-HTML field is `data.text`. */
const TEXT_FIELD_BLOCK_TYPES = new Set(['paragraph', 'header', 'quote'])

/** Block types that carry inline HTML in a recursive `data.items` list. */
const ITEM_LIST_BLOCK_TYPES = new Set(['nested-list', 'checklist'])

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

  if (ITEM_LIST_BLOCK_TYPES.has(block.type) && Array.isArray(data.items)) {
    const items = transformItems(data.items, transform)
    if (items === null) return block
    return { ...block, data: { ...data, items } }
  }

  return block
}

/** Recursively rewrite list-entry HTML; `null` means nothing changed. */
function transformItems(items: unknown[], transform: HtmlTransform): unknown[] | null {
  let changed = false
  const next = items.map((item) => {
    if (item === null || typeof item !== 'object') return item
    const entry = item as Record<string, unknown>
    let updated = entry

    // nested-list entries carry `content`, checklist entries carry `text`.
    const field = typeof entry.content === 'string'
      ? 'content'
      : typeof entry.text === 'string'
        ? 'text'
        : null
    if (field !== null) {
      const value = entry[field] as string
      const replaced = transform(value)
      if (replaced !== value) {
        updated = { ...updated, [field]: replaced }
        changed = true
      }
    }

    if (Array.isArray(entry.items)) {
      const children = transformItems(entry.items, transform)
      if (children !== null) {
        updated = { ...updated, items: children }
        changed = true
      }
    }

    return updated
  })
  return changed ? next : null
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
function resolveHTML(html: string, references: InlineReference[]): string {
  const container = parseFragment(html, '[[')
  if (container === null) return html

  const byRaw = new Map<string, InlineReference>()
  for (const reference of references) byRaw.set(reference.raw.trim(), reference)

  let changed = false
  for (const node of candidateTextNodes(container, '[[')) {
    const rewritten = rewriteTextNode(node, (raw) => {
      const reference = byRaw.get(raw.trim())
      if (reference === undefined) return null
      const anchor = document.createElement('a')
      anchor.setAttribute('href', buildFlowReferenceHref(reference))
      anchor.textContent = reference.targetTitle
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
function unresolveHTML(html: string): string {
  const container = parseFragment(html, '#flow-reference?')
  if (container === null) return html

  let changed = false
  for (const anchor of Array.from(container.querySelectorAll('a'))) {
    const parsed = parseFlowReferenceHref(anchor.getAttribute('href') ?? '')
    if (parsed === null) continue
    anchor.replaceWith(document.createTextNode(`[[${stripWrappingBrackets(parsed.token)}]]`))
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
  return transformBlocks(blocks, (html) => resolveHTML(html, inlineReferences))
}

/** Restore canonical wiki tokens from flow-reference anchors (save path). */
export function unresolveReferenceBlocks(blocks: FlowBlock[]): FlowBlock[] {
  return transformBlocks(blocks, unresolveHTML)
}
