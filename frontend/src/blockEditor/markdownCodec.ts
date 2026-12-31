/**
 * Markdown ↔ Editor.js block-data codec.
 *
 * This is the load-bearing module of the Editor.js migration: Flow stores
 * every document as plain markdown on disk (the architectural invariant —
 * the CLI and the SQLite index both read it), while Editor.js works on block
 * JSON. The codec maps between the two through a remark AST (remark-parse +
 * remark-gfm), which is dramatically more robust than scraping editor HTML.
 *
 * Design rules:
 *
 * 1. **Lossless fallback.** Any top-level construct the codec does not
 *    understand (H4+ headings, raw HTML blocks, definitions, …) becomes a
 *    `rawMarkdown` block holding the verbatim source slice, which is written
 *    back unchanged on save. Content is never dropped on parse.
 * 2. **Stable round-trips.** For supported constructs,
 *    `blocksToMarkdown(markdownToBlocks(md))` re-parses to an equivalent
 *    AST (module-level tests enforce this per construct).
 * 3. **Flow links are ordinary links.** Wiki-style references
 *    (`#flow-reference?...`), date links (`#flow-date?...`) and asset links
 *    (`/api/files?...`) are markdown links with special hrefs; the codec
 *    passes them through untouched and the shell interprets clicks.
 *
 * Block vocabulary (Editor.js tool → `type`):
 *
 *   paragraph      { text }                       (built-in default tool)
 *   header         { text, level: 1|2|3 }         @editorjs/header
 *   list-item      { marker, depth, content, checked?, collapsed? }  local ListItem tool
 *   quote          { text }                       @editorjs/quote
 *   code           { code, lang }                 @editorjs/code
 *   table          { content: string[][] }        @editorjs/table
 *   image          { file: { url }, caption }     @editorjs/image
 *   attachment     { file: { url, name, extension } }  @editorjs/attaches
 *   pdf            { url, name }                  local FlowPDF tool
 *   command        { documentId, task? }          local FlowCommand tool
 *   delimiter      { }                            @editorjs/delimiter
 *   rawMarkdown    { source }                     local passthrough tool
 *
 * Mermaid/Excalidraw content is stored as `code` blocks with their `lang`
 * (`mermaid` / `excalidraw`) so the custom tools in task 3 can render them.
 *
 * Attachment and PDF blocks are embeddings of an asset link: a paragraph whose
 * only child is a link to `/api/files` is promoted to the matching block, which
 * is what makes an existing note full of asset links render as cards instead of
 * bare anchors. A `command` block is a fenced `flow-command` code block holding
 * a command document id (plus an optional task name) on its own lines.
 */

import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'

import { htmlInlineToMarkdown, mdastInlineChildrenToHTML } from './inlineMarkdown'
import {
  blockIndentLevel,
  blockIndentMarker,
  parseBlockIndentMarker,
  withBlockIndent,
} from './blockIndent'
import {
  imageAlignLevel,
  imageAlignMarker,
  imageWidthLevel,
  imageWidthMarker,
  parseImageAlignMarker,
  parseImageWidthMarker,
  withImageAlign,
  withImageWidth,
  type ImageAlign,
} from './imageWidth'
import {
  parsePdfAnnotationsMarker,
  pdfAnnotationsMarker,
  withPdfAnnotations,
  type PdfAnnotations,
} from './pdfAnnotations'

/** A generic mdast node — we only need the fields we actually read. */
type MdastNode = {
  type: string
  value?: string
  url?: string
  alt?: string | null
  lang?: string | null
  meta?: string | null
  depth?: number
  ordered?: boolean
  start?: number | null
  spread?: boolean | null
  checked?: boolean | null
  align?: (string | null)[] | null
  position?: { start: { offset: number }; end: { offset: number } }
  children?: MdastNode[]
}

/** Editor.js block as we pass it to/from the editor (tool name + data). */
export interface FlowBlock {
  type: string
  data: Record<string, unknown>
  /** Editor.js tune data; carries `flowBlock: { blockId, createdAt }`. */
  tunes?: Record<string, unknown>
}

/**
 * An embedded asset link (`/api/files?path=…`), as recognised in markdown.
 * `href` is the normalised path+query so a click handler can use it directly.
 */
export interface FlowAssetLink {
  href: string
  path: string
  name: string
  extension: string
  isPDF: boolean
}

/** Glyphs that mark a bullet item as a collapsible toggle. */
export const TOGGLE_OPEN_GLYPH = '▾'
export const TOGGLE_CLOSED_GLYPH = '▸'

/** A list item's marker style. One block type covers all four. */
export type ListMarker = 'bullet' | 'ordered' | 'check' | 'toggle'

/** One list item block. `depth` is the indent level (0 = top level). */
export interface FlowListItemData {
  marker: ListMarker
  depth: number
  content: string
  checked?: boolean
  collapsed?: boolean
}

const parser = unified().use(remarkParse).use(remarkGfm)

/** Heading levels the header tool supports; deeper headings fall back to raw. */
const MAX_HEADING_LEVEL = 3

// ---------------------------------------------------------------------------
// markdown → blocks
// ---------------------------------------------------------------------------

/** Raw `value` of a leaf mdast node (html, code, text), empty when absent. */
function nodeText(node: MdastNode): string {
  const value = (node as { value?: unknown }).value
  return typeof value === 'string' ? value : ''
}

/** Parse a markdown document into Editor.js block data. */
export function markdownToBlocks(markdown: string): FlowBlock[] {
  const tree = parser.parse(markdown ?? '')
  const blocks: FlowBlock[] = []
  // Marker comments belong to the block after them, not to a block of their
  // own: an `<!-- flow-indent: N -->` line carries indentation markdown cannot
  // express on the block itself, and `<!-- flow-image-width: N -->` carries a
  // resized image's width (see `blockEditor/blockIndent`, `imageWidth`).
  let pendingIndent = 0
  let pendingImageWidth = 0
  let pendingImageAlign: ImageAlign | null = null
  let pendingPdf: PdfAnnotations | null = null
  for (const child of (tree.children ?? []) as unknown as MdastNode[]) {
    if (child.type === 'html') {
      const level = parseBlockIndentMarker(nodeText(child))
      if (level !== null) {
        pendingIndent = level
        continue
      }
      const width = parseImageWidthMarker(nodeText(child))
      if (width !== null) {
        pendingImageWidth = width
        continue
      }
      const align = parseImageAlignMarker(nodeText(child))
      if (align !== null) {
        pendingImageAlign = align
        continue
      }
      const pdf = parsePdfAnnotationsMarker(nodeText(child))
      if (pdf !== null) {
        pendingPdf = pdf
        continue
      }
    }
    const start = blocks.length
    appendBlockForNode(child, markdown, blocks)
    if (blocks.length > start) {
      if (pendingIndent > 0) {
        blocks[start] = withBlockIndent(blocks[start], pendingIndent)
        pendingIndent = 0
      }
      if (pendingImageWidth > 0 && blocks[start].type === 'image') {
        blocks[start] = withImageWidth(blocks[start], pendingImageWidth)
        pendingImageWidth = 0
      }
      if (pendingImageAlign !== null && blocks[start].type === 'image') {
        blocks[start] = withImageAlign(blocks[start], pendingImageAlign)
        pendingImageAlign = null
      }
      if (pendingPdf !== null && blocks[start].type === 'pdf') {
        blocks[start] = withPdfAnnotations(blocks[start], pendingPdf)
        pendingPdf = null
      }
    }
  }
  if (blocks.length === 0) {
    // Empty document: the editor expects at least one (empty) paragraph.
    blocks.push({ type: 'paragraph', data: { text: '' } })
  }
  return blocks
}

/** Convert one top-level mdast node into zero or more blocks. */
function appendBlockForNode(node: MdastNode, source: string, out: FlowBlock[]): void {
  switch (node.type) {
    case 'paragraph': {
      // A paragraph consisting solely of an image becomes an image block, and
      // one consisting solely of a simple asset link becomes an attachment (or
      // a PDF reader, by extension); everything else maps to the paragraph tool.
      const onlyChild = node.children?.length === 1 ? node.children[0] : undefined
      if (onlyChild?.type === 'image') {
        // The image tool renders only from `file.url` (its `set data` reads
        // `file` and ignores a top-level `url`), and it takes the alt text from
        // `caption`. Emitting the tool's own shape is what makes a paragraph
        // parsed out of Markdown show its picture instead of an empty uploader.
        out.push({
          type: 'image',
          data: { file: { url: onlyChild.url ?? '' }, caption: onlyChild.alt ?? '' },
        })
        return
      }
      const asset = onlyChild?.type === 'link' ? assetLinkFromLink(onlyChild) : null
      if (asset !== null) {
        out.push(assetBlockFor(asset))
        return
      }
      out.push({ type: 'paragraph', data: { text: inlineHTML(node) } })
      return
    }
    case 'heading': {
      const depth = node.depth ?? 1
      if (depth >= 1 && depth <= MAX_HEADING_LEVEL) {
        out.push({ type: 'header', data: { text: inlineHTML(node), level: depth } })
      } else {
        // H4+ has no tool; keep the heading line verbatim.
        out.push(rawBlock(node, source))
      }
      return
    }
    case 'list': {
      out.push(...listItemBlocks(node))
      return
    }
    case 'blockquote': {
      // Quote tool holds one HTML text field; nested quotes/blocks are joined
      // with hard breaks (structure flattened, content preserved).
      out.push({ type: 'quote', data: { text: blockChildrenToHTML(node) } })
      return
    }
    case 'code': {
      const lang = node.lang ?? ''
      if (lang === 'mermaid' || lang === 'excalidraw' || lang === 'math') {
        // Flow's custom block content: distinct types so Editor.js dispatches
        // to the custom tools (mermaid/excalidraw/math) instead of the plain
        // code tool. Same `{ code, lang }` data shape.
        out.push({ type: lang, data: { code: node.value ?? '', lang } })
        return
      }
      if (lang === 'flow-command') {
        const command = commandDataFromFence(node.value ?? '')
        if (command !== null) {
          out.push({ type: 'command', data: command })
          return
        }
        // A fence with no document id is not a usable command reference; keep
        // it as ordinary code so nothing is lost.
      }
      out.push({ type: 'code', data: { code: node.value ?? '', lang } })
      return
    }
    case 'table': {
      out.push({ type: 'table', data: { content: tableRows(node) } })
      return
    }
    case 'thematicBreak': {
      out.push({ type: 'delimiter', data: {} })
      return
    }
    default: {
      // Unknown or unsupported construct: verbatim raw block (lossless).
      out.push(rawBlock(node, source))
    }
  }
}

/**
 * Parse a `/api/files?path=…` link into its asset parts, or null when the
 * paragraph should stay a plain paragraph.
 *
 * Deliberately conservative so the promotion is lossless: only a link whose
 * label is a single plain-text run is embedded. A label with inline formatting,
 * or one containing `[`/`]` (which the link syntax cannot re-emit verbatim),
 * stays an ordinary paragraph link.
 */
function assetLinkFromLink(link: MdastNode): FlowAssetLink | null {
  const label = link.children?.length === 1 && link.children[0].type === 'text' ? link.children[0].value ?? '' : null
  if (label === null || label.trim() === '' || /[[\]]/.test(label)) return null

  const href = link.url ?? ''
  let parsed: URL
  try {
    parsed = new URL(href, 'http://flow.local')
  } catch {
    return null
  }
  if (parsed.pathname !== '/api/files') return null

  const rawPath = (parsed.searchParams.get('path') ?? '').trim()
  if (rawPath === '') return null

  let path = rawPath
  try {
    path = decodeURIComponent(rawPath)
  } catch {
    // Keep the encoded value when it is not valid percent-encoding.
  }

  const segments = path.split('/')
  const name = segments[segments.length - 1] || label
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''

  return {
    href: `${parsed.pathname}${parsed.search}`,
    path,
    name: label,
    extension,
    isPDF: extension === 'pdf',
  }
}

/** The block an asset link becomes: a PDF reader, otherwise an attachment. */
function assetBlockFor(asset: FlowAssetLink): FlowBlock {
  if (asset.isPDF) {
    return { type: 'pdf', data: { url: asset.href, name: asset.name } }
  }
  return {
    type: 'attachment',
    data: { file: { url: asset.href, name: asset.name, extension: asset.extension } },
  }
}

/**
 * Parse the body of a `flow-command` fence. Line 1 is the command document id;
 * a second non-empty line is the optional pinned task. Returns null when the
 * fence carries no id, so the caller can keep it as plain code.
 */
function commandDataFromFence(code: string): { documentId: string; task?: string } | null {
  const lines = code.split('\n').map((line) => line.trim()).filter((line) => line !== '')
  const documentId = lines[0] ?? ''
  if (documentId === '') return null
  const task = lines[1]
  return task === undefined ? { documentId } : { documentId, task }
}

/** Build a rawMarkdown block from a node's verbatim source slice. */
function rawBlock(node: MdastNode, source: string): FlowBlock {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  const slice = start != null && end != null ? source.slice(start, end) : ''
  return { type: 'rawMarkdown', data: { source: slice } }
}

/** Inline children of a node rendered as the HTML fragment tools store. */
function inlineHTML(node: MdastNode): string {
  return mdastInlineChildrenToHTML(node.children as never)
}

/** Parse a Markdown list into one block per item, depth-first. */
function listItemBlocks(node: MdastNode): FlowBlock[] {
  return (node.children ?? []).flatMap((item) => itemBlocks(item, listBaseMarker(node), 0))
}

/** The marker inherited from a list node; individual items may override it. */
function listBaseMarker(node: MdastNode): ListMarker {
  return node.ordered ? 'ordered' : 'bullet'
}

/**
 * A Markdown list merged across blank lines can mix bullets, task items and
 * toggle items, so the marker belongs to the item rather than the list.
 */
function markerForItem(item: MdastNode, base: ListMarker): ListMarker {
  if (item.checked != null) return 'check'
  if (base === 'bullet') {
    const content = itemContent(item).content.trimStart()
    if (content.startsWith(TOGGLE_OPEN_GLYPH) || content.startsWith(TOGGLE_CLOSED_GLYPH)) return 'toggle'
  }
  return base
}

function itemBlocks(item: MdastNode, base: ListMarker, depth: number): FlowBlock[] {
  const marker = markerForItem(item, base)
  const { content, nested } = itemContent(item)
  const data: Record<string, unknown> = { marker, depth, content }
  if (marker === 'check') {
    data.checked = item.checked === true
  } else if (marker === 'toggle') {
    const parsed = splitToggleGlyph(content)
    data.content = parsed.body
    data.collapsed = parsed.collapsed
  }
  const blocks: FlowBlock[] = [{ type: 'list-item', data }]
  for (const child of nested) {
    const childBase = listBaseMarker(child)
    blocks.push(...(child.children ?? []).flatMap((entry) => itemBlocks(entry, childBase, depth + 1)))
  }
  return blocks
}

/** An item's own text (paragraphs joined with <br>) and its nested lists. */
function itemContent(item: MdastNode): { content: string; nested: MdastNode[] } {
  const contentParts: string[] = []
  const nested: MdastNode[] = []
  for (const child of item.children ?? []) {
    if (child.type === 'list') {
      nested.push(child)
    } else if (child.type === 'paragraph') {
      contentParts.push(inlineHTML(child))
    } else {
      const text = serializeChildToText(child)
      if (text) contentParts.push(escapeTextLine(text))
    }
  }
  return { content: contentParts.join('<br>'), nested }
}

/** Strip a leading disclosure glyph, returning the label and closed state. */
function splitToggleGlyph(content: string): { body: string; collapsed: boolean } {
  const trimmed = content.replace(/^[ \t]+/, '')
  if (trimmed.startsWith(TOGGLE_CLOSED_GLYPH)) {
    return { body: trimmed.slice(TOGGLE_CLOSED_GLYPH.length).replace(/^[ \t]+/, ''), collapsed: true }
  }
  if (trimmed.startsWith(TOGGLE_OPEN_GLYPH)) {
    return { body: trimmed.slice(TOGGLE_OPEN_GLYPH.length).replace(/^[ \t]+/, ''), collapsed: false }
  }
  return { body: content, collapsed: false }
}

/** Table rows as string[][] (plain text cells; cell formatting flattened). */
function tableRows(node: MdastNode): string[][] {
  return (node.children ?? []).map((row) =>
    (row.children ?? []).map((cell) => cellText(cell)),
  )
}

/** Plain text of a table cell (formatting markers stripped). */
function cellText(cell: MdastNode): string {
  const html = inlineHTML(cell)
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim()
}

/** Best-effort plain text for block children inside list items/quotes. */
function serializeChildToText(node: MdastNode): string {
  if (node.type === 'code') return node.value ?? ''
  return (node.children ?? []).map(inlineHTML).join(' ')
}

function escapeTextLine(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Join a blockquote's children (paragraphs, nested quotes, lists) into HTML. */
function blockChildrenToHTML(node: MdastNode): string {
  const parts: string[] = []
  for (const child of node.children ?? []) {
    if (child.type === 'paragraph') {
      parts.push(inlineHTML(child))
    } else if (child.type === 'blockquote') {
      parts.push(blockChildrenToHTML(child))
    } else if (child.type === 'list') {
      parts.push(listItemsToPlainText(child))
    } else {
      const text = serializeChildToText(child)
      if (text) parts.push(text)
    }
  }
  return parts.join('<br>')
}

function listItemsToPlainText(list: MdastNode): string {
  const lines: string[] = []
  for (const item of list.children ?? []) {
    const text = (item.children ?? [])
      .filter((c) => c.type === 'paragraph')
      .map(inlineHTML)
      .join(' ')
    lines.push(text)
  }
  return lines.join('<br>')
}

// ---------------------------------------------------------------------------
// blocks → markdown
// ---------------------------------------------------------------------------

/** Serialize Editor.js block data back into a markdown document. */
export function blocksToMarkdown(blocks: FlowBlock[]): string {
  const parts: string[] = []
  let listLines: string[] = []
  let numbers: Record<number, number> = {}
  let childIndents: Record<number, string> = {}
  let topMarker = ''
  const flushList = () => {
    if (listLines.length === 0) return
    parts.push(listLines.join('\n'))
    listLines = []
    numbers = {}
    childIndents = {}
    topMarker = ''
  }
  for (const block of blocks ?? []) {
    if (block?.type === 'list-item') {
      const depth = itemDepth(block.data)
      const marker = itemMarker(block.data)
      if (depth === 0) {
        if (listLines.length > 0 && topMarker !== '' && marker !== topMarker) flushList()
        if (topMarker === '') topMarker = marker
      }
      listLines.push(listItemMarkdown(block, numbers, childIndents))
      continue
    }
    flushList()
    const md = blockToMarkdown(block)
    if (md === '') continue
    // Indentation and image width ride on their own marker lines: indenting a
    // block in markdown itself would change what the block is, and `![…](…)`
    // has no width.
    const markers: string[] = []
    const indent = blockIndentLevel(block)
    if (indent > 0) markers.push(blockIndentMarker(indent))
    const width = imageWidthLevel(block)
    if (width > 0) markers.push(imageWidthMarker(width))
    const align = imageAlignLevel(block)
    if (align !== 'left') markers.push(imageAlignMarker(align))
    const pdf = pdfAnnotationsMarker(block.data)
    if (pdf !== null) markers.push(pdf)
    parts.push(markers.length > 0 ? `${markers.join('\n')}\n${md}` : md)
  }
  flushList()
  return parts.join('\n\n')
}

function blockToMarkdown(block: FlowBlock): string {
  switch (block?.type) {
    case 'paragraph': {
      return htmlInlineToMarkdown(str(block.data.text))
    }
    case 'header': {
      const level = Math.min(Math.max(Number(block.data.level) || 1, 1), 6)
      return `${'#'.repeat(level)} ${htmlInlineToMarkdown(str(block.data.text))}`.trimEnd()
    }
    case 'list-item': {
      return listItemMarkdown(block, {}, {})
    }
    case 'quote': {
      const text = htmlInlineToMarkdown(str(block.data.text))
      return text
        .split('\n')
        .map((line) => `> ${line}`.trimEnd())
        .join('\n')
    }
    case 'code': {
      const lang = str(block.data.lang)
      const code = str(block.data.code)
      const fence = longestFenceIn(code)
      return `${fence}${lang}\n${code}\n${fence}`
    }
    case 'mermaid':
    case 'excalidraw':
    case 'math': {
      // Custom block content stored as `{ code }`; serialize with the block
      // type as the fence language (mermaid/excalidraw/math).
      const code = str(block.data.code)
      const fence = longestFenceIn(code)
      return `${fence}${block.type}\n${code}\n${fence}`
    }
    case 'table': {
      return tableToMarkdown(block.data.content as unknown as unknown[][] | undefined)
    }
    case 'image': {
      // `@editorjs/image` stores the file under `file` and the alt text as
      // `caption`. The flat `{ url, alt }` shape is still read because blocks
      // written before the editor used this tool (and hand-authored ones) carry
      // it, and dropping the url would export an image as an empty link.
      const file = block.data.file
      const fields = (file !== null && typeof file === 'object' ? file : {}) as Record<string, unknown>
      const url = str(fields.url) || str(block.data.url)
      if (url === '') return ''
      const alt = str(block.data.caption) || str(block.data.alt)
      return `![${alt || 'image'}](${url})`
    }
    case 'attachment': {
      // `@editorjs/attaches` stores the file under `file`; only url and name are
      // expressible in a markdown link, so size/extension are dropped here (and
      // the file is re-read on the parse direction without them).
      const file = block.data.file
      const fields = (file !== null && typeof file === 'object' ? file : {}) as Record<string, unknown>
      const url = str(fields.url)
      if (url === '') return ''
      return linkMarkdown(str(fields.name) || url, url)
    }
    case 'pdf': {
      const url = str(block.data.url)
      if (url === '') return ''
      return linkMarkdown(str(block.data.name) || url, url)
    }
    case 'command': {
      const documentId = str(block.data.documentId)
      if (documentId === '') return ''
      const task = str(block.data.task)
      const code = task === '' ? documentId : `${documentId}\n${task}`
      const fence = longestFenceIn(code)
      return `${fence}flow-command\n${code}\n${fence}`
    }
    case 'delimiter': {
      return '---'
    }
    case 'rawMarkdown': {
      // Verbatim passthrough — the losslessness guarantee.
      return str(block.data.source)
    }
    default: {
      // Unknown block type: drop it rather than emit garbage; the codec only
      // ever produces types it can read back.
      return ''
    }
  }
}

function itemDepth(data: Record<string, unknown>): number {
  const value = Number(data.depth)
  return Number.isFinite(value) ? Math.min(Math.max(Math.trunc(value), 0), 12) : 0
}

function itemMarker(data: Record<string, unknown>): ListMarker {
  switch (data.marker) {
    case 'ordered':
    case 'check':
    case 'toggle':
      return data.marker
    default:
      return 'bullet'
  }
}

/**
 * Serialize one item block into a list line. Indentation follows the parent
 * marker's width (2 columns for bullets/checks/toggles, digits + space for
 * ordered markers), which is what makes remark nest the next item correctly.
 */
function listItemMarkdown(
  block: FlowBlock,
  numbers: Record<number, number>,
  childIndents: Record<number, string>,
): string {
  const depth = itemDepth(block.data)
  const marker = itemMarker(block.data)
  for (const level of Object.keys(childIndents)) {
    if (Number(level) > depth) delete childIndents[Number(level)]
  }

  let prefix = '-'
  if (marker === 'ordered') {
    numbers[depth] = (numbers[depth] ?? 0) + 1
    prefix = `${numbers[depth]}.`
  } else if (marker === 'check') {
    numbers[depth] = 0
    prefix = `- ${block.data.checked === true ? '[x]' : '[ ]'}`
  } else if (marker === 'toggle') {
    numbers[depth] = 0
    prefix = `- ${block.data.collapsed === true ? TOGGLE_CLOSED_GLYPH : TOGGLE_OPEN_GLYPH}`
  } else {
    numbers[depth] = 0
  }

  const indent = childIndents[depth - 1] ?? '  '.repeat(depth)
  const content = htmlInlineToMarkdown(str(block.data.content))
  const contentLines = content.split('\n')
  const childWidth = marker === 'ordered' ? prefix.length + 1 : 2
  const childIndent = `${indent}${' '.repeat(childWidth)}`
  childIndents[depth] = childIndent
  const lines = [`${indent}${prefix} ${contentLines[0]}`]
  for (const line of contentLines.slice(1)) lines.push(`${childIndent}${line}`)
  return lines.join('\n')
}

/** A markdown link with no markup in the label (the asset-block spelling). */
function linkMarkdown(label: string, url: string): string {
  return `[${label}](${url})`
}

/** Pick a code fence longer than any backtick run inside the code. */
function longestFenceIn(code: string): string {
  const runs = code.match(/`+/g)?.map((run) => run.length) ?? []
  return '`'.repeat(Math.max(3, (runs.sort((a, b) => b - a)[0] ?? 0) + 1))
}

function tableCellMarkdown(value: unknown): string {
  let html = ''
  if (typeof value === 'string') html = value
  else if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record.html === 'string') html = record.html
  }
  return htmlInlineToMarkdown(html).replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

function tableToMarkdown(content: unknown[][] | undefined): string {
  const rows = Array.isArray(content) ? content : []
  if (rows.length === 0) return ''
  const width = Math.max(...rows.map((row) => (Array.isArray(row) ? row.length : 0)), 1)
  const cell = (value: unknown) => ` ${tableCellMarkdown(value)} `
  const header = Array.isArray(rows[0]) ? rows[0] : []
  const lines = [
    `|${header.map(cell).join('|')}|`,
    `|${Array.from({ length: width }, () => ' --- ').join('|')}|`,
    ...rows.slice(1).map((row) => `|${Array.from({ length: width }, (_, i) => cell(Array.isArray(row) ? row[i] : undefined)).join('|')}|`),
  ]
  return lines.join('\n')
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

// ---------------------------------------------------------------------------
// Test helper
// ---------------------------------------------------------------------------

/**
 * Normalize an mdast tree for round-trip comparisons: strip positional and
 * serializer-only metadata that provably differs without semantic change
 * (offsets, table alignment columns, ordered start numbers).
 */
export function normalizeMdast(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(normalizeMdast)
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'position' || key === 'align' || key === 'start' || key === 'spread') continue
      out[key] = normalizeMdast(value)
    }
    return out
  }
  return node
}

/** Parse markdown to a normalized AST (for round-trip assertions). */
export function parseNormalized(markdown: string): unknown {
  return normalizeMdast(parser.parse(markdown))
}
