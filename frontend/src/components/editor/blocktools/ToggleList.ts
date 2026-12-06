/**
 * Toggle list block tool (collapsible disclosure items).
 *
 * The open/closed state is part of the block data, not UI state: it lives in a
 * leading glyph on each item (`▾` open, `▸` closed), which is the markdown
 * spelling both codecs agree on — a bullet list whose item begins with the
 * glyph is a toggle list (`internal/blockjson` and `markdownCodec.ts`). The
 * glyph is stripped from the editable text so the writer only sees the label.
 *
 * Keyboard model mirrors the checklist tool:
 *   - Enter     → new sibling item after the caret item; on an empty leaf item,
 *                 leaves the list with a paragraph below
 *   - Backspace → on an empty leaf item leaves the list the same way, on any
 *                 other empty item removes it
 *   - Tab       → indent under the previous sibling (becomes its child)
 *   - Shift+Tab → outdent to the grandparent list, after the parent item
 */

import type { API, BlockTool, BlockToolData } from '@editorjs/editorjs'

import { TOGGLE_CLOSED_GLYPH, TOGGLE_OPEN_GLYPH } from '../../../blockEditor/markdownCodec'

export { TOGGLE_CLOSED_GLYPH, TOGGLE_OPEN_GLYPH }

const GLYPH_PATTERN = /^\s*([▾▸])\s*/

export interface ToggleItemData extends BlockToolData {
  /** Item label HTML, without the glyph. */
  content: string
  items: ToggleItemData[]
}

/** Read an item's stored content as its disclosure state plus label HTML. */
export function toggleBody(content: string): { open: boolean; body: string } {
  const match = GLYPH_PATTERN.exec(content)
  if (match === null) return { open: true, body: content }
  return { open: match[1] === TOGGLE_OPEN_GLYPH, body: content.slice(match[0].length) }
}

/** Store a label with its glyph, the form the markdown codec round-trips. */
export function toggleContent(body: string, open: boolean): string {
  const glyph = open ? TOGGLE_OPEN_GLYPH : TOGGLE_CLOSED_GLYPH
  return body === '' ? glyph : `${glyph} ${body}`
}

/**
 * Copy the item tree. Editor.js hands the same data object to every insertion
 * of a tool (the `/` menu command data is shared), so editing by reference
 * would leak one list's items into the next list inserted after it.
 */
function cloneItems(items: ToggleItemData[]): ToggleItemData[] {
  return items.map((item) => ({ content: item.content, items: cloneItems(item.items) }))
}

export class ToggleList implements BlockTool {
  private api: API
  private data: { items: ToggleItemData[] }
  private readOnly: boolean
  private holder: HTMLElement | null = null
  private itemNodes = new Map<ToggleItemData, { row: HTMLElement; body: HTMLElement; children: HTMLElement }>()
  /** The tooltip currently shown for a chevron, and the button it describes. */
  private tooltip: HTMLElement | null = null
  private tooltipTarget: HTMLButtonElement | null = null

  static get toolbox() {
    return {
      title: 'Toggle list',
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6h10M4 12h16M4 18h8"/><path d="m18 8 3 3-3 3"/></svg>',
    }
  }

  static get isReadOnlySupported() {
    return true
  }

  constructor({ data, api, readOnly }: { data?: { items?: ToggleItemData[] }; api: API; readOnly?: boolean }) {
    this.api = api
    this.readOnly = readOnly === true
    const items = Array.isArray(data?.items) && data.items.length > 0
      ? data.items
      : [{ content: toggleContent('', true), items: [] }]
    this.data = { items: cloneItems(items) }
  }

  render(): HTMLElement {
    const holder = document.createElement('div')
    holder.classList.add('flow-toggle-list')
    this.holder = holder
    this.renderItems(this.data.items, holder, 0)
    return holder
  }

  save(): { items: ToggleItemData[] } {
    // this.data is kept current by the editable divs and the chevron buttons.
    // Hand out a copy: the array is the tool's live state, and Editor.js keeps
    // whatever save() returns as the block's data (which editors, callers and
    // duplicated blocks can then read without sharing this instance's tree).
    return { items: cloneItems(this.data.items) }
  }

  removed(): void {
    this.hideTooltip()
  }

  destroy(): void {
    this.hideTooltip()
  }

  private renderItems(items: ToggleItemData[], parent: HTMLElement, depth: number): void {
    for (const item of items) {
      const { open, body } = toggleBody(item.content)

      const row = document.createElement('div')
      row.classList.add('flow-toggle-item')
      row.style.paddingLeft = depth === 0 ? '0' : `${depth * 20}px`

      const chevron = document.createElement('button')
      chevron.type = 'button'
      chevron.classList.add('flow-toggle-chevron')
      chevron.textContent = open ? TOGGLE_OPEN_GLYPH : TOGGLE_CLOSED_GLYPH
      chevron.setAttribute('aria-expanded', open ? 'true' : 'false')
      chevron.setAttribute('aria-label', open ? 'Collapse item' : 'Expand item')
      chevron.disabled = this.readOnly

      const bodyEl = document.createElement('div')
      bodyEl.classList.add('flow-toggle-item-text')
      bodyEl.contentEditable = this.readOnly ? 'false' : 'true'
      bodyEl.innerHTML = body
      bodyEl.addEventListener('input', () => {
        const state = toggleBody(item.content).open
        item.content = toggleContent(bodyEl.innerHTML, state)
      })
      bodyEl.addEventListener('keydown', (event) => this.handleItemKeyDown(event, item, bodyEl))

      const children = document.createElement('div')
      children.classList.add('flow-toggle-children')
      children.hidden = !open

      const toggle = () => {
        if (this.readOnly) return
        const next = !toggleBody(item.content).open
        // Keep whatever the writer has typed since the last commit.
        item.content = toggleContent(bodyEl.innerHTML, next)
        chevron.textContent = next ? TOGGLE_OPEN_GLYPH : TOGGLE_CLOSED_GLYPH
        chevron.setAttribute('aria-expanded', next ? 'true' : 'false')
        chevron.setAttribute('aria-label', next ? 'Collapse item' : 'Expand item')
        children.hidden = !next
        // The label changed under the pointer: keep an open tooltip truthful.
        if (this.tooltip !== null && this.tooltipTarget === chevron) {
          this.tooltip.textContent = chevron.getAttribute('aria-label') ?? ''
          this.positionTooltip()
        }
      }
      chevron.addEventListener('mousedown', (event) => event.preventDefault())
      // The whole row is the target: clicking the label toggles just like the
      // chevron (the chevron's own click bubbles here, so it must not have a
      // handler of its own or the state would flip twice). A click that ends a
      // text selection is caret work, not a toggle.
      row.addEventListener('click', (event) => {
        if (this.readOnly) return
        const selection = window.getSelection()
        if (selection !== null && !selection.isCollapsed) return
        const target = event.target
        const clickedLabel = target instanceof Node && bodyEl.contains(target)
        toggle()
        if (clickedLabel && document.activeElement !== bodyEl) {
          bodyEl.focus({ preventScroll: true })
        }
      })
      // A real tooltip (not a `title` attribute): shown on hover and keyboard
      // focus, and positioned outside the scrolling editor so it is not clipped.
      chevron.addEventListener('pointerenter', () => this.showTooltip(chevron))
      chevron.addEventListener('pointerleave', () => {
        if (this.tooltipTarget === chevron) this.hideTooltip()
      })
      chevron.addEventListener('focus', () => this.showTooltip(chevron))
      chevron.addEventListener('blur', () => {
        if (this.tooltipTarget === chevron) this.hideTooltip()
      })

      row.append(chevron, bodyEl)
      parent.append(row)
      this.itemNodes.set(item, { row, body: bodyEl, children })
      parent.append(children)
      this.renderItems(item.items, children, depth + 1)
    }
  }

  private handleItemKeyDown(event: KeyboardEvent, item: ToggleItemData, body: HTMLElement): void {
    if (this.readOnly) return
    // Editor.js listens for the same keys above this block and would add a new
    // paragraph (Enter), move focus (Tab) or merge blocks (Backspace) on top of
    // the list edit — so handled keys stop here as well as defaulting nothing.
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      // Enter on an empty leaf exits the list (a new paragraph below), the same
      // way other block editors end a list; anything else adds a sibling.
      if ((body.textContent ?? '').trim() === '' && item.items.length === 0) {
        this.exitList(item)
        return
      }
      this.insertSiblingAfter(item)
      return
    }
    if (event.key === 'Backspace' && (body.textContent ?? '').trim() === '') {
      event.preventDefault()
      event.stopPropagation()
      // Same exit as Enter, so both keys end the list from an empty item.
      if (item.items.length === 0) {
        this.exitList(item)
        return
      }
      this.removeItem(item)
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      if (event.shiftKey) this.outdentItem(item)
      else this.indentItem(item)
    }
  }

  // ---------------------------------------------------------------------------
  // Tree surgery — every mutation re-renders so indentation and nesting match.
  // ---------------------------------------------------------------------------

  private findContainingList(item: ToggleItemData, list = this.data.items): ToggleItemData[] | null {
    if (list.includes(item)) return list
    for (const child of list) {
      const found = this.findContainingList(item, child.items)
      if (found) return found
    }
    return null
  }

  private findParentList(list: ToggleItemData[], candidate = this.data.items): ToggleItemData[] | null {
    for (const item of candidate) {
      if (item.items === list) return candidate
      const found = this.findParentList(list, item.items)
      if (found) return found
    }
    return null
  }

  /** The top-level item that contains `item` (or `item` itself when it is top level). */
  private findRootItem(item: ToggleItemData, list = this.data.items): ToggleItemData | null {
    for (const candidate of list) {
      if (candidate === item) return candidate
      if (this.containsItem(candidate, item)) return candidate
    }
    return null
  }

  private containsItem(parent: ToggleItemData, item: ToggleItemData): boolean {
    return parent.items.some((child) => child === item || this.containsItem(child, item))
  }

  private insertSiblingAfter(item: ToggleItemData): void {
    const list = this.findContainingList(item)
    if (!list) return
    const index = list.indexOf(item)
    const sibling: ToggleItemData = { content: toggleContent('', true), items: [] }
    list.splice(index + 1, 0, sibling)
    this.refresh(sibling)
  }

  /**
   * Leave the list: drop the empty item and put an empty paragraph after the
   * block, with the caret in it. When that item was the block's last one, the
   * empty toggle block is replaced instead of left behind. Items below an empty
   * item in the middle move into a second toggle list under the paragraph, so
   * the list is split rather than losing them or reordering them above it.
   */
  private exitList(item: ToggleItemData): void {
    const list = this.findContainingList(item)
    if (list === null) return
    const index = list.indexOf(item)
    if (index < 0) return
    const blockIndex = this.api.blocks.getCurrentBlockIndex()
    if (blockIndex < 0) return

    // Find the root ancestor before removing the item: splitting happens at the
    // top level, so a nested empty item keeps its ancestors (and their
    // remaining children) above, while the root items after that ancestor move
    // into a second list under the new paragraph.
    const rootItem = this.findRootItem(item)
    const rootIndex = rootItem === null ? -1 : this.data.items.indexOf(rootItem)
    list.splice(index, 1)
    const splitIndex = rootItem === null
      ? this.data.items.length
      : rootItem === item
        ? index
        : rootIndex + 1
    const trailing = this.data.items.slice(splitIndex)
    if (trailing.length > 0) {
      this.data.items.splice(splitIndex)
      this.refresh()
      this.api.blocks.insert('paragraph', { text: '' }, undefined, blockIndex + 1, false)
      this.api.blocks.insert('toggle-list', { items: trailing }, undefined, blockIndex + 2, false)
      this.api.caret.setToBlock(blockIndex + 1, 'start')
      return
    }

    if (this.data.items.length === 0) {
      // Insert first so the delete below never leaves the editor blockless.
      this.api.blocks.insert('paragraph', { text: '' }, undefined, blockIndex, false)
      this.api.blocks.delete(blockIndex + 1)
      this.api.caret.setToBlock(blockIndex, 'start')
      return
    }

    this.refresh()
    this.api.blocks.insert('paragraph', { text: '' }, undefined, blockIndex + 1, false)
    this.api.caret.setToBlock(blockIndex + 1, 'start')
  }

  private removeItem(item: ToggleItemData): void {
    const list = this.findContainingList(item)
    if (!list) return
    const index = list.indexOf(item)
    list.splice(index, 1)
    if (list.length === 0) {
      list.push({ content: toggleContent('', true), items: [] })
    }
    this.refresh()
  }

  private indentItem(item: ToggleItemData): void {
    const list = this.findContainingList(item)
    if (!list) return
    const index = list.indexOf(item)
    if (index <= 0) return
    const previous = list[index - 1]
    list.splice(index, 1)
    previous.items.push(item)
    previous.content = toggleContent(toggleBody(previous.content).body, true)
    this.refresh(item)
  }

  private outdentItem(item: ToggleItemData): void {
    const list = this.findContainingList(item)
    if (!list) return
    const parentList = this.findParentList(list)
    if (!parentList) return
    const index = list.indexOf(item)
    list.splice(index, 1)
    const parentIndex = parentList.findIndex((candidate) => candidate.items === list)
    parentList.splice(parentIndex + 1, 0, item)
    this.refresh(item)
  }

  private showTooltip(target: HTMLButtonElement): void {
    this.hideTooltip()
    const tooltip = document.createElement('div')
    tooltip.className = 'flow-toggle-tooltip'
    tooltip.setAttribute('role', 'tooltip')
    tooltip.textContent = target.getAttribute('aria-label') ?? ''
    document.body.appendChild(tooltip)
    this.tooltip = tooltip
    this.tooltipTarget = target
    this.positionTooltip()
    document.addEventListener('keydown', this.handleTooltipKeyDown, true)
    window.addEventListener('scroll', this.hideTooltip, true)
    window.addEventListener('resize', this.hideTooltip)
  }

  private readonly hideTooltip = (): void => {
    if (this.tooltip === null) return
    document.removeEventListener('keydown', this.handleTooltipKeyDown, true)
    window.removeEventListener('scroll', this.hideTooltip, true)
    window.removeEventListener('resize', this.hideTooltip)
    this.tooltip.remove()
    this.tooltip = null
    this.tooltipTarget = null
  }

  private readonly handleTooltipKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') this.hideTooltip()
  }

  /** Above the chevron when it fits, below otherwise; clamped to the viewport. */
  private positionTooltip(): void {
    const tooltip = this.tooltip
    const target = this.tooltipTarget
    if (tooltip === null || target === null) return
    const anchor = target.getBoundingClientRect()
    const box = tooltip.getBoundingClientRect()
    const margin = 8
    const gap = 6
    const above = anchor.top - box.height - gap
    const top = above >= margin ? above : anchor.bottom + gap
    const left = Math.min(
      Math.max(margin, anchor.left + anchor.width / 2 - box.width / 2),
      Math.max(margin, window.innerWidth - box.width - margin),
    )
    tooltip.style.top = `${Math.round(top)}px`
    tooltip.style.left = `${Math.round(left)}px`
  }

  private refresh(focusItem?: ToggleItemData): void {
    const holder = this.holder
    if (!holder) return
    this.hideTooltip()
    this.itemNodes.clear()
    holder.innerHTML = ''
    this.renderItems(this.data.items, holder, 0)
    if (!focusItem) return
    const nodes = this.itemNodes.get(focusItem)
    if (!nodes) return
    nodes.body.focus()
    const selection = window.getSelection()
    const range = document.createRange()
    range.selectNodeContents(nodes.body)
    range.collapse(false)
    selection?.removeAllRanges()
    selection?.addRange(range)
  }
}
