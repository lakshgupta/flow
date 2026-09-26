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
 *   - Enter      → new sibling item after the caret item
 *   - Backspace  → remove the item when its text is empty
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
    this.data = {
      items: Array.isArray(data?.items) && data.items.length > 0
        ? data.items
        : [{ text: '', checked: false, items: [] }],
    }
  }

  render(): HTMLElement {
    const holder = document.createElement('div')
    holder.classList.add('flow-nested-checklist')
    this.renderItems(this.data.items, holder, 0)
    this.nodes = { holder }
    return holder
  }

  save(): { items: CheckItemData[] } {
    return { items: this.data.items }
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
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          this.insertSiblingAfter(item)
        } else if (event.key === 'Backspace' && text.textContent === '') {
          event.preventDefault()
          this.removeItem(item)
        } else if (event.key === 'Tab') {
          event.preventDefault()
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
