/**
 * Nested checklist block tool (checkboxes at any depth).
 *
 * The official @editorjs/checklist tool stores a FLAT item list — rendering a
 * document's nested task list through it would flatten the hierarchy in the
 * editor data and destroy nesting on the next save, violating the codec's
 * losslessness guarantee. This local tool keeps the same recursive
 * `{ text, checked, items }` shape the codec emits, so nested task lists
 * round-trip.
 *
 * Keyboard model:
 *   - Enter      → new sibling item after the caret item; on an empty leaf item,
 *                  leaves the list with a paragraph below
 *   - Backspace  → on an empty leaf item leaves the list the same way, on any
 *                  other empty item removes it
 *   - Tab        → indent under the previous sibling (becomes its child)
 *   - Shift+Tab  → outdent to the grandparent list, after the parent item
 */

import type { API, BlockTool, BlockToolData } from '@editorjs/editorjs'

export interface CheckItemData extends BlockToolData {
  text: string
  checked: boolean
  items: CheckItemData[]
}

/** Mutable view of one item's DOM, kept for focus restoration after re-renders. */
type ItemNodes = { row: HTMLDivElement; text: HTMLDivElement }

/**
 * Copy the item tree. Editor.js hands the same data object to every insertion
 * of a tool (the `/` menu command data is shared), so editing by reference
 * would leak one list's items into the next checklist inserted after it.
 */
function cloneItems(items: CheckItemData[]): CheckItemData[] {
  return items.map((item) => ({
    text: item.text,
    checked: item.checked,
    items: cloneItems(item.items),
  }))
}

export class NestedChecklist implements BlockTool {
  private api: API
  private data: { items: CheckItemData[] }
  private readOnly: boolean
  private nodes: { holder: HTMLElement } = { holder: null as unknown as HTMLElement }
  private itemNodes = new Map<CheckItemData, ItemNodes>()

  static get toolbox() {
    return {
      title: 'Checklist',
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
    }
  }

  static get isReadOnlySupported() {
    return true
  }

  constructor({ data, api, readOnly }: { data?: { items?: CheckItemData[] }; api: API; readOnly?: boolean }) {
    this.api = api
    this.readOnly = readOnly === true
    const items = Array.isArray(data?.items) && data.items.length > 0
      ? data.items
      : [{ text: '', checked: false, items: [] }]
    this.data = { items: cloneItems(items) }
  }

  render(): HTMLElement {
    const holder = document.createElement('div')
    holder.classList.add('flow-nested-checklist')
    this.renderItems(this.data.items, holder, 0)
    this.nodes = { holder }
    return holder
  }

  save(): { items: CheckItemData[] } {
    // Hand out a copy: the array is the tool's live state, and Editor.js keeps
    // whatever save() returns as the block's data (which editors, callers and
    // duplicated blocks can then read without sharing this instance's tree).
    return { items: cloneItems(this.data.items) }
  }

  /** Render a list level recursively; registers DOM nodes for focus restore. */
  private renderItems(items: CheckItemData[], parent: HTMLElement, depth: number): void {
    for (const item of items) {
      const row = document.createElement('div')
      row.classList.add('flow-checklist-item')
      row.style.marginLeft = depth === 0 ? '0' : `${depth * 20}px`

      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.checked = item.checked
      checkbox.disabled = this.readOnly
      checkbox.addEventListener('change', () => {
        item.checked = checkbox.checked
        row.classList.toggle('flow-checklist-item--checked', checkbox.checked)
      })

      const text = document.createElement('div')
      text.contentEditable = this.readOnly ? 'false' : 'true'
      text.classList.add('flow-checklist-item-text')
      text.innerHTML = item.text
      text.addEventListener('input', () => {
        item.text = text.innerHTML
      })
      text.addEventListener('keydown', (event) => {
        // Editor.js listens for the same keys above this block and would add a new
        // paragraph (Enter), move focus (Tab) or merge blocks (Backspace) on top
        // of the list edit — so handled keys stop here as well as defaulting nothing.
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          event.stopPropagation()
          // Enter on an empty leaf exits the list (a new paragraph below).
          if ((text.textContent ?? '').trim() === '' && item.items.length === 0) {
            this.exitList(item)
            return
          }
          this.insertSiblingAfter(item)
        } else if (event.key === 'Backspace' && (text.textContent ?? '').trim() === '') {
          event.preventDefault()
          event.stopPropagation()
          // Same exit as Enter, so both keys end the list from an empty item.
          if (item.items.length === 0) {
            this.exitList(item)
            return
          }
          this.removeItem(item)
        } else if (event.key === 'Tab') {
          event.preventDefault()
          event.stopPropagation()
          if (event.shiftKey) this.outdentItem(item)
          else this.indentItem(item)
        }
      })

      if (item.checked) row.classList.add('flow-checklist-item--checked')
      row.appendChild(checkbox)
      row.appendChild(text)
      parent.appendChild(row)
      this.itemNodes.set(item, { row, text })

      if (item.items.length > 0) {
        this.renderItems(item.items, parent, depth + 1)
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Tree surgery helpers — every mutation is followed by refresh() so the DOM
  // (including indentation) matches the data model.
  // ---------------------------------------------------------------------------

  /** Locate the list containing the item; returns null when not found. */
  private findContainingList(item: CheckItemData, list = this.data.items): CheckItemData[] | null {
    if (list.includes(item)) return list
    for (const child of list) {
      const found = this.findContainingList(item, child.items)
      if (found) return found
    }
    return null
  }

  /** Locate the list that contains `list` as a child group; null for root. */
  private findParentList(list: CheckItemData[], candidate = this.data.items): CheckItemData[] | null {
    for (const item of candidate) {
      if (item.items === list) return candidate
      const found = this.findParentList(list, item.items)
      if (found) return found
    }
    return null
  }

  /** The top-level item that contains `item` (or `item` itself when it is top level). */
  private findRootItem(item: CheckItemData, list = this.data.items): CheckItemData | null {
    for (const candidate of list) {
      if (candidate === item) return candidate
      if (this.containsItem(candidate, item)) return candidate
    }
    return null
  }

  private containsItem(parent: CheckItemData, item: CheckItemData): boolean {
    return parent.items.some((child) => child === item || this.containsItem(child, item))
  }

  /**
   * Leave the list: drop the empty item and put an empty paragraph after the
   * block, with the caret in it. When that item was the block's last one, the
   * empty checklist block is replaced instead of left behind. Items below an
   * empty item move into a second checklist under the paragraph, splitting at
   * the parent level for a nested item, the same as the toggle list.
   */
  private exitList(item: CheckItemData): void {
    const list = this.findContainingList(item)
    if (list === null) return
    const index = list.indexOf(item)
    if (index < 0) return
    const blockIndex = this.api.blocks.getCurrentBlockIndex()
    if (blockIndex < 0) return

    // Find the root ancestor before removing the item so the split point is known.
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
      this.api.blocks.insert('checklist', { items: trailing }, undefined, blockIndex + 2, false)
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

  private insertSiblingAfter(item: CheckItemData): void {
    const list = this.findContainingList(item)
    if (!list) return
    const index = list.indexOf(item)
    const sibling: CheckItemData = { text: '', checked: false, items: [] }
    list.splice(index + 1, 0, sibling)
    this.refresh(sibling)
  }

  private removeItem(item: CheckItemData): void {
    const list = this.findContainingList(item)
    if (!list) return
    const index = list.indexOf(item)
    list.splice(index, 1)
    if (list.length === 0) {
      // Keep at least one editable item so the block never collapses.
      list.push({ text: '', checked: false, items: [] })
    }
    this.refresh()
  }

  /** Tab: move the item under the previous sibling as its last child. */
  private indentItem(item: CheckItemData): void {
    const list = this.findContainingList(item)
    if (!list) return
    const index = list.indexOf(item)
    if (index <= 0) return // nothing to indent under
    const previous = list[index - 1]
    list.splice(index, 1)
    previous.items.push(item)
    this.refresh(item)
  }

  /** Shift+Tab: move the item out to the grandparent list, after the parent. */
  private outdentItem(item: CheckItemData): void {
    const list = this.findContainingList(item)
    if (!list) return
    const parentList = this.findParentList(list)
    if (!parentList) return // already top-level
    const index = list.indexOf(item)
    list.splice(index, 1)
    // The parent item is the one whose `items` is this list.
    const parentIndex = parentList.findIndex((candidate) => candidate.items === list)
    parentList.splice(parentIndex + 1, 0, item)
    this.refresh(item)
  }

  /** Re-render in place and restore focus to `focusItem` when given. */
  private refresh(focusItem?: CheckItemData): void {
    const holder = this.nodes.holder
    if (!holder) return
    this.itemNodes.clear()
    holder.innerHTML = ''
    this.renderItems(this.data.items, holder, 0)
    if (focusItem) {
      const nodes = this.itemNodes.get(focusItem)
      if (nodes) {
        nodes.text.focus()
        // Place the caret at the end of the (empty) text.
        const selection = window.getSelection()
        const range = document.createRange()
        range.selectNodeContents(nodes.text)
        range.collapse(false)
        selection?.removeAllRanges()
        selection?.addRange(range)
      }
    }
  }
}
