/**
 * One list item per Editor.js block.
 *
 * Bullets, numbered lists, checklists and toggle lists share this tool and a
 * single stored shape: `{ marker, depth, content, checked?, collapsed? }`.
 * `depth` is the item's indentation level; a block's descendants are simply the
 * following blocks with a greater nesting level, which is what lets every item
 * be an ordinary block (its own settings menu, pin and metadata) while still
 * round-tripping a normal Markdown list.
 *
 * Nesting is not list-only: an indented image, table, diagram or PDF carries
 * its level in the `flowIndent` tune, and {@link blockNestingDepth} reads both.
 * That makes a nested image a descendant of the item above it — it moves with
 * the subtree, hides under a collapsed toggle, and ends no list run.
 *
 * Keyboard model (outliner):
 *   Enter      → split at the caret; the rest of the line carries the item's
 *                nested children with it. On an empty item the list continues
 *                with a new item at the same depth
 *   Tab        → indent under the previous item, carrying the subtree
 *   Shift+Tab  → outdent, carrying the subtree; on a top-level item the line
 *                itself leaves the list and becomes a paragraph
 *   Backspace  → at the start: outdent, merge into the previous item, or leave
 *                the list when there is no previous list item
 *
 */

import type { API, BlockAPI, BlockTool, BlockToolData } from '@editorjs/editorjs'

import {
  TOGGLE_CLOSED_GLYPH,
  TOGGLE_OPEN_GLYPH,
  type ListMarker,
} from '../../../blockEditor/markdownCodec'
import { NESTING_INDENT_PX } from '../../../blockEditor/blockIndent'
import { applyBlockIndent, normalizeBlockIndent } from './BlockIndentTune'
import { isTabKey } from './keyboard'

export interface ListItemData extends BlockToolData {
  marker?: ListMarker
  depth?: number
  content?: string
  checked?: boolean
  collapsed?: boolean
}

const MAX_DEPTH = 8
/** One nesting step, shared with the `flowIndent` tune so both columns line up. */
const INDENT_WIDTH = NESTING_INDENT_PX

/** Elements that can hold a caret, i.e. blocks that arrows can enter. */
const EDITABLE = '[contenteditable="true"], textarea, input'

function normalizeMarker(value: unknown): ListMarker {
  switch (value) {
    case 'ordered':
    case 'check':
    case 'toggle':
      return value
    default:
      return 'bullet'
  }
}

function normalizeDepth(value: unknown): number {
  const depth = Number(value)
  if (!Number.isFinite(depth)) return 0
  return Math.min(Math.max(Math.trunc(depth), 0), MAX_DEPTH)
}

/** Normalized view of stored data, shared with tests. */
export function normalizeListItem(data: ListItemData | undefined): Required<Pick<ListItemData, 'marker' | 'depth' | 'content'>> & {
  checked: boolean
  collapsed: boolean
} {
  return {
    marker: normalizeMarker(data?.marker),
    depth: normalizeDepth(data?.depth),
    content: typeof data?.content === 'string' ? data.content : '',
    checked: data?.checked === true,
    collapsed: data?.collapsed === true,
  }
}

/** Block data read from the rendered DOM (the tool's live state). */
function itemElement(block: BlockAPI): HTMLElement | null {
  return block.holder.querySelector<HTMLElement>('.flow-list-item')
}

/** The content column: the element the `flowIndent` tune writes its level on. */
function contentColumn(block: BlockAPI): HTMLElement | null {
  return block.holder.querySelector<HTMLElement>(':scope > .ce-block__content')
    ?? block.holder.querySelector<HTMLElement>('.ce-block__content')
}

/**
 * Nesting level of any block: a list item's `depth`, or the `flowIndent` level
 * of an image, table, diagram, PDF … So one helper answers "how deep is this
 * block" for the whole document, and a nested image takes part in the list
 * hierarchy instead of ending it.
 */
export function blockNestingDepth(block: BlockAPI | undefined): number {
  if (block === undefined) return -1
  const item = itemElement(block)
  if (item !== null) return normalizeDepth(item.dataset.depth)
  return normalizeBlockIndent(contentColumn(block)?.dataset.flowIndent)
}

/** Put DOM focus on whatever editable now holds the caret. */
function focusCaretEditable(): void {
  const selection = window.getSelection()
  const node = selection?.anchorNode ?? null
  const element = node === null
    ? null
    : node.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node.parentElement
  const editable = element?.closest<HTMLElement>(EDITABLE) ?? null
  editable?.focus({ preventScroll: true })
}

/**
 * Put an image inside a list item's own content: the item and its marker stay,
 * and the picture renders under the item's text in the same block.
 *
 * `/` opens on an empty block, so the item may still hold the typed `/image`
 * query; a bare query is cleared first. A trailing `<br>` keeps a caret place
 * under the picture, so typing can continue in the same item.
 */
export function insertListItemImage(text: HTMLElement, url: string, alt = ''): void {
  if (/^\s*\/\S*\s*$/.test(text.textContent ?? '')) text.textContent = ''
  if ((text.innerHTML ?? '').trim() !== '') text.appendChild(document.createElement('br'))
  const image = document.createElement('img')
  image.setAttribute('src', url)
  image.setAttribute('alt', alt)
  text.appendChild(image)
  text.appendChild(document.createElement('br'))
  focusListItemEnd(text)
}

/** Put the caret at the end of an item's text, after its last child. */
export function focusListItemEnd(text: HTMLElement): void {
  text.focus({ preventScroll: true })
  const range = document.createRange()
  range.selectNodeContents(text)
  range.collapse(false)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

/** Numbering, indentation and collapsed-descendant visibility for all items. */
export function decorateListItems(holder: HTMLElement): void {
  const counts: number[] = []
  const collapsed: number[] = []
  holder.querySelectorAll<HTMLElement>('.ce-block').forEach((block) => {
    const item = block.querySelector<HTMLElement>('.flow-list-item')
    const depth = item === null
      ? normalizeBlockIndent(block.querySelector<HTMLElement>(':scope > .ce-block__content')?.dataset.flowIndent)
      : normalizeDepth(item.dataset.depth)

    while (collapsed.length > 0 && collapsed[collapsed.length - 1] >= depth) collapsed.pop()
    block.style.display = collapsed.length > 0 ? 'none' : ''

    if (item === null) {
      // An indented block is part of the list's nesting; only a flush block
      // ends the current list, so a later ordered run starts at 1.
      if (depth === 0) counts.length = 0
      return
    }

    counts.length = depth + 1
    const marker = normalizeMarker(item.dataset.marker)
    const markerEl = item.querySelector<HTMLElement>('.flow-list-item-marker')
    if (markerEl !== null) markerEl.hidden = marker === 'check' || marker === 'toggle'
    if (marker === 'ordered') {
      counts[depth] = (counts[depth] ?? 0) + 1
      if (markerEl !== null) markerEl.textContent = `${counts[depth]}.`
    } else {
      counts[depth] = 0
      if (markerEl !== null) markerEl.textContent = marker === 'bullet' ? '•' : ''
    }
    item.style.paddingLeft = `${depth * INDENT_WIDTH}px`

    if (marker === 'toggle') {
      const isCollapsed = item.dataset.collapsed === 'true'
      const chevron = item.querySelector<HTMLButtonElement>('.flow-list-item-chevron')
      if (chevron !== null) {
        chevron.textContent = isCollapsed ? TOGGLE_CLOSED_GLYPH : TOGGLE_OPEN_GLYPH
        chevron.setAttribute('aria-expanded', String(!isCollapsed))
        chevron.setAttribute('aria-label', isCollapsed ? 'Expand item' : 'Collapse item')
      }
      if (isCollapsed) collapsed.push(depth)
    }
  })
}

export class ListItem implements BlockTool {
  private readonly api: API
  private readonly readOnly: boolean
  private data = normalizeListItem(undefined)
  private root: HTMLElement | null = null
  private text: HTMLElement | null = null
  private checkbox: HTMLInputElement | null = null

  static get toolbox() {
    return {
      title: 'List item',
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 6h13M8 12h13M8 18h13"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/></svg>',
    }
  }

  static get isReadOnlySupported() {
    return true
  }

  // Without an explicit sanitizer Editor.js applies its base inline whitelist
  // to `content`, which drops `<br>` — a Shift+Enter line break inside an item
  // rendered fine but vanished on save. The paragraph tool declares the same
  // allowance for its `text` field. `style` on a picture carries the width a
  // resize set (`inlineImageResize.ts`), so it has to survive too.
  static get sanitize() {
    return { content: { br: true, img: { src: true, alt: true, style: true } } }
  }

  // Lets Editor.js's style control and "Convert to" carry the item's text when
  // switching between a list item, a paragraph, a heading and a quote.
  static get conversionConfig() {
    return { export: 'content', import: 'content' }
  }

  constructor({ data, api, readOnly }: { data?: ListItemData; api: API; readOnly?: boolean }) {
    this.api = api
    this.readOnly = readOnly === true
    this.data = normalizeListItem(data)
  }

  render(): HTMLElement {
    const root = document.createElement('div')
    root.className = 'flow-list-item'
    root.dataset.marker = this.data.marker
    root.dataset.depth = String(this.data.depth)
    root.dataset.collapsed = String(this.data.collapsed)
    root.style.paddingLeft = `${this.data.depth * INDENT_WIDTH}px`

    const marker = document.createElement('span')
    marker.className = 'flow-list-item-marker'
    marker.setAttribute('aria-hidden', 'true')

    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.className = 'flow-list-item-checkbox'
    checkbox.checked = this.data.checked
    checkbox.disabled = this.readOnly
    checkbox.hidden = this.data.marker !== 'check'
    checkbox.addEventListener('change', () => {
      this.data.checked = checkbox.checked
      root.classList.toggle('flow-list-item--checked', checkbox.checked)
      this.api.blocks.getBlockByIndex(this.api.blocks.getCurrentBlockIndex())?.dispatchChange()
    })

    const chevron = document.createElement('button')
    chevron.type = 'button'
    chevron.className = 'flow-list-item-chevron'
    chevron.hidden = this.data.marker !== 'toggle'
    chevron.disabled = this.readOnly
    chevron.textContent = this.data.collapsed ? TOGGLE_CLOSED_GLYPH : TOGGLE_OPEN_GLYPH
    chevron.addEventListener('mousedown', (event) => event.preventDefault())
    chevron.addEventListener('click', (event) => {
      event.preventDefault()
      if (this.readOnly) return
      this.data.collapsed = !this.data.collapsed
      root.dataset.collapsed = String(this.data.collapsed)
      this.announceDecoration()
      this.currentBlock()?.dispatchChange()
      decorateListItems(this.holder())
    })

    const text = document.createElement('div')
    text.className = 'flow-list-item-text'
    text.contentEditable = this.readOnly ? 'false' : 'true'
    text.innerHTML = this.data.content
    text.addEventListener('input', () => {
      this.data.content = text.innerHTML
    })
    text.addEventListener('keydown', (event) => this.handleKeyDown(event, text))

    // One fixed-width slot keeps bullets, checkboxes and chevrons aligned in a
    // single column, so an item's text starts at the same x at a given depth.
    const slot = document.createElement('span')
    slot.className = 'flow-list-item-marker-slot'
    slot.append(marker, checkbox, chevron)
    root.append(slot, text)
    if (this.data.checked) root.classList.add('flow-list-item--checked')
    this.root = root
    this.text = text
    this.checkbox = checkbox
    return root
  }

  save(): ListItemData {
    const root = this.root
    const text = this.text
    if (root === null || text === null) {
      return { ...this.data }
    }
    const marker = normalizeMarker(root.dataset.marker)
    const result: ListItemData = {
      marker,
      depth: normalizeDepth(root.dataset.depth),
      content: text.innerHTML,
    }
    if (marker === 'check') result.checked = this.checkbox?.checked === true
    if (marker === 'toggle') result.collapsed = root.dataset.collapsed === 'true'
    this.data = { ...this.data, ...result }
    return result
  }

  private holder(): HTMLElement {
    const root = this.root
    return root?.closest('.codex-editor') as HTMLElement ?? document.body
  }

  /** Index of this item, even before Editor.js updates its "current" block. */
  private ownIndex(): number {
    const current = this.api.blocks.getCurrentBlockIndex()
    if (this.itemAt(current) === this.root) return current
    for (let index = 0; index < this.api.blocks.getBlocksCount(); index += 1) {
      if (this.itemAt(index) === this.root) return index
    }
    return current
  }

  private currentBlock(): BlockAPI | undefined {
    return this.api.blocks.getBlockByIndex(this.ownIndex())
  }

  private itemAt(index: number): HTMLElement | null {
    const block = this.api.blocks.getBlockByIndex(index)
    return block === undefined ? null : itemElement(block)
  }

  private itemDepthAt(index: number): number {
    const item = this.itemAt(index)
    return item === null ? -1 : normalizeDepth(item.dataset.depth)
  }

  /** Nesting level of the block at `index`, list item or not. */
  private blockDepthAt(index: number): number {
    return blockNestingDepth(this.api.blocks.getBlockByIndex(index))
  }

  /** Index of the last descendant of the item at `index`. */
  private subtreeEnd(index: number): number {
    const depth = this.blockDepthAt(index)
    let end = index
    for (let cursor = index + 1; cursor < this.api.blocks.getBlocksCount(); cursor += 1) {
      const childDepth = this.blockDepthAt(cursor)
      if (childDepth <= depth) break
      end = cursor
    }
    return end
  }

  private announceDecoration(): void {
    this.root?.dispatchEvent(new CustomEvent('flow:list-decorations', { bubbles: true }))
  }

  private focusTextAtStart(item: HTMLElement | null): void {
    const text = item?.querySelector<HTMLElement>('.flow-list-item-text')
    if (text === null || text === undefined) return
    text.focus()
    const range = document.createRange()
    range.selectNodeContents(text)
    range.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  private focusTextAtEnd(item: HTMLElement | null): void {
    const text = item?.querySelector<HTMLElement>('.flow-list-item-text')
    if (text === null || text === undefined) return
    text.focus()
    const range = document.createRange()
    range.selectNodeContents(text)
    range.collapse(false)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  private async handleKeyDown(event: KeyboardEvent, text: HTMLElement): Promise<void> {
    if (this.readOnly) return
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      await this.split(text)
      return
    }
    if (isTabKey(event)) {
      event.preventDefault()
      event.stopPropagation()
      await this.changeDepth(event.shiftKey ? -1 : 1)
      return
    }
    if (event.key === 'Backspace' && caretAtStart(text)) {
      event.preventDefault()
      event.stopPropagation()
      await this.backspace(text)
    }
  }

  private async split(text: HTMLElement): Promise<void> {
    const index = this.ownIndex()
    if (index < 0) return
    const end = this.subtreeEnd(index)

    const selection = window.getSelection()
    const range = selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
    let afterHTML = ''
    let afterText = ''
    if (range !== null && text.contains(range.startContainer)) {
      const after = range.cloneRange()
      after.setEnd(text, text.childNodes.length)
      const fragment = after.extractContents()
      afterText = fragment.textContent ?? ''
      const container = document.createElement('div')
      container.appendChild(fragment)
      afterHTML = container.innerHTML
    }
    this.data.content = text.innerHTML

    const marker = normalizeMarker(this.root?.dataset.marker)
    const depth = normalizeDepth(this.root?.dataset.depth)
    const inserted = await this.api.blocks.insert(
      'list-item',
      {
        marker,
        depth,
        content: afterHTML,
        ...(marker === 'check' ? { checked: false } : {}),
        ...(marker === 'toggle' ? { collapsed: false } : {}),
      },
      undefined,
      end + 1,
      false,
    )
    // The text that moved to the next line takes the nested children with it:
    // after the split they are the new item's descendants, not this one's.
    // Enter at the very end of a line moves no text, so the children stay put
    // and the new item lands after them, as a sibling.
    if (end > index && afterText.trim() !== '') this.api.blocks.move(index + 1, end + 1)
    this.api.caret.setToBlock(index + 1, 'start')
    this.focusTextAtStart(itemElement(inserted))
    this.currentBlock()?.dispatchChange()
    this.announceDecoration()
    decorateListItems(this.holder())
  }

  /**
   * Shift+Tab on a top-level item: there is no parent to leave, so the line
   * itself leaves the list. It stays where it is and becomes a paragraph — an
   * empty line stays an empty paragraph — so the caret ends up on the next line
   * of the list section, outside the list, never up in the text above it.
   */
  private async leaveList(index: number): Promise<void> {
    const block = this.currentBlock()
    if (block === undefined) return
    const content = this.text?.innerHTML ?? ''
    await this.api.blocks.convert(block.id, 'paragraph', { text: content })
    this.api.caret.setToBlock(index, 'start')
    focusCaretEditable()
    this.announceDecoration()
    decorateListItems(this.holder())
  }

  private async changeDepth(delta: number): Promise<void> {
    const root = this.root
    if (root === null) return
    const index = this.ownIndex()
    if (index < 0) return
    const current = normalizeDepth(root.dataset.depth)
    if (delta > 0) {
      const previous = this.blockDepthAt(index - 1)
      // Indent under the previous block only; a deeper previous block would
      // mean moving the item out, not in.
      if (previous < current) return
      if (current >= MAX_DEPTH) return
    }
    if (delta < 0 && current === 0) {
      await this.leaveList(index)
      return
    }

    // The item and its whole subtree move one level, images and tables too.
    const end = this.subtreeEnd(index)
    for (let cursor = index; cursor <= end; cursor += 1) {
      const block = this.api.blocks.getBlockByIndex(cursor)
      if (block === undefined) continue
      const item = itemElement(block)
      if (item !== null) {
        const depth = Math.max(0, normalizeDepth(item.dataset.depth) + delta)
        item.dataset.depth = String(depth)
        item.style.paddingLeft = `${depth * INDENT_WIDTH}px`
      } else {
        const content = contentColumn(block)
        if (content === null) continue
        applyBlockIndent(content, normalizeBlockIndent(normalizeBlockIndent(content.dataset.flowIndent) + delta))
      }
      block.dispatchChange()
    }
    this.focusTextAtEnd(root)
    this.announceDecoration()
    decorateListItems(this.holder())
  }

  private async backspace(text: HTMLElement): Promise<void> {
    const index = this.ownIndex()
    if (index < 0) return
    const depth = normalizeDepth(this.root?.dataset.depth)
    if (depth > 0) {
      await this.changeDepth(-1)
      return
    }

    const previous = this.api.blocks.getBlockByIndex(index - 1)
    const previousItem = previous === undefined ? null : itemElement(previous)
    if (previousItem !== null) {
      // Never merge upward into a nested item: that would swallow this line
      // into another item's children. Wait for Shift+Tab instead.
      if (this.itemDepthAt(index - 1) > depth) return
      const previousText = previousItem.querySelector<HTMLElement>('.flow-list-item-text')
      if (previousText !== null) {
        previousText.innerHTML += text.innerHTML
        previous?.dispatchChange()
      }
      this.api.blocks.delete(index)
      this.focusTextAtEnd(previousItem)
      this.announceDecoration()
      decorateListItems(this.holder())
      return
    }

    // No list item above: this line leaves the list.
    const content = text.innerHTML
    const empty = (text.textContent ?? '').trim() === ''
    if (empty || index === 0) {
      await this.exitToListParagraph(index)
      return
    }
    const block = this.currentBlock()
    if (block === undefined) return
    await this.api.blocks.convert(block.id, 'paragraph', { text: content })
    this.api.caret.setToBlock(index, 'start')
    focusCaretEditable()
    this.announceDecoration()
    decorateListItems(this.holder())
  }

  private async exitToListParagraph(index: number): Promise<void> {
    await this.api.blocks.insert('paragraph', { text: '' }, undefined, index, false)
    this.api.blocks.delete(index + 1)
    this.api.caret.setToBlock(index, 'start')
    this.announceDecoration()
  }
}

/** True when the caret sits at the very start of `element`. */
function caretAtStart(element: HTMLElement): boolean {
  const selection = window.getSelection()
  if (selection === null || selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (!range.collapsed || !element.contains(range.startContainer)) return false
  const before = range.cloneRange()
  before.selectNodeContents(element)
  before.setEnd(range.startContainer, range.startOffset)
  return before.toString().length === 0
}
