/**
 * Helpers for acting on a multi-cell table selection.
 *
 * Each table cell is its own contenteditable host, so the browser cannot keep a
 * native text range across several cells. FlowTable marks the selected cells on
 * the table wrapper and selects the active cell's contents; the helpers here
 * let inline tools find every selected cell and treat their contents as one
 * selection without touching table structure.
 */

export interface CellInlineTagSpec {
  /** Tag written when the format is turned on. */
  addTag: string
  /** Tags treated as the same format when checking or removing it. */
  matchTags: string[]
}

interface HighlightConstructor {
  new (...ranges: Range[]): unknown
}

interface HighlightRegistry {
  set(name: string, highlight: unknown): void
  delete(name: string): void
}

interface CssWithHighlights {
  highlights?: HighlightRegistry
}

const HIGHLIGHT_NAME = 'flow-table-cell-selection'
let highlightOwner: HTMLElement | null = null

/** The selected cells when `range` sits in a multi-cell table selection. */
export function getMultiSelectedTableCells(range: Range): HTMLTableCellElement[] | null {
  const container = range.startContainer
  const element = container instanceof Element ? container : container.parentElement
  const cell = element?.closest<HTMLTableCellElement>('.flow-table-cell') ?? null
  const wrapper = cell?.closest<HTMLElement>('.flow-table-wrap') ?? null
  if (wrapper === null || !wrapper.classList.contains('flow-table-wrap--multi-selected')) return null
  const cells = Array.from(wrapper.querySelectorAll<HTMLTableCellElement>('.flow-table-cell-selected'))
  return cells.length > 1 ? cells : null
}

/** Highlight the contents of every selected cell in browsers that support it. */
export function setTableCellContentHighlight(owner: HTMLElement | null, cells: HTMLTableCellElement[]): void {
  const root = globalThis as unknown as { CSS?: CssWithHighlights; Highlight?: HighlightConstructor }
  const registry = root.CSS?.highlights
  const HighlightCtor = root.Highlight
  if (registry === undefined || HighlightCtor === undefined) return

  if (owner === null || cells.length < 2) {
    if (highlightOwner !== null) {
      try {
        registry.delete(HIGHLIGHT_NAME)
      } catch {
        // The highlight registry may be unavailable in a locked-down webview.
      }
      highlightOwner = null
    }
    return
  }

  const ranges = cells.map((cell) => {
    const range = document.createRange()
    range.selectNodeContents(cell)
    return range
  })
  try {
    registry.set(HIGHLIGHT_NAME, new HighlightCtor(...ranges))
    highlightOwner = owner
  } catch {
    // Ignore unsupported highlight construction; the cell outlines still show selection.
  }
}

/** Non-empty text nodes inside a cell, skipping form controls and images. */
export function collectCellTextNodes(cell: HTMLElement): Text[] {
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if ((node.textContent ?? '').trim() === '') return NodeFilter.FILTER_REJECT
      const parent = node.parentElement
      if (parent === null || parent.closest('input, img') !== null) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })
  const nodes: Text[] = []
  let current = walker.nextNode()
  while (current !== null) {
    nodes.push(current as Text)
    current = walker.nextNode()
  }
  return nodes
}

function unwrapElement(element: Element): void {
  const parent = element.parentNode
  if (parent === null) return
  while (element.firstChild !== null) parent.insertBefore(element.firstChild, element)
  parent.removeChild(element)
}

function isInsideMatch(node: Node, cell: Element, matchTags: string[]): boolean {
  const tags = new Set(matchTags.map((tag) => tag.toUpperCase()))
  let element = node.parentElement
  while (element !== null && element !== cell) {
    if (tags.has(element.tagName)) return true
    element = element.parentElement
  }
  return false
}

/**
 * Toggle a simple inline tag across every selected cell's text.
 *
 * When all text in the selected cells already carries the format, it is removed;
 * otherwise the format is added to every unformatted text node. Structure such
 * as lists, checklists, images and line breaks is kept intact.
 */
export function toggleCellInlineTag(cells: HTMLTableCellElement[], spec: CellInlineTagSpec): void {
  if (cells.length === 0) return
  const selector = spec.matchTags.join(',')
  const textByCell = cells.map((cell) => collectCellTextNodes(cell))
  const hasText = textByCell.some((nodes) => nodes.length > 0)
  const allMarked = hasText && textByCell.every((nodes) =>
    nodes.every((node) => {
      const cell = node.parentElement?.closest<HTMLTableCellElement>('.flow-table-cell') ?? null
      return cell !== null && isInsideMatch(node, cell, spec.matchTags)
    }),
  )

  cells.forEach((cell, index) => {
    if (allMarked) {
      const matches = Array.from(cell.querySelectorAll(selector)).filter((element) => cell.contains(element))
      for (const element of matches.reverse()) unwrapElement(element)
      return
    }
    for (const node of textByCell[index] ?? []) {
      if (isInsideMatch(node, cell, spec.matchTags)) continue
      const wrapper = document.createElement(spec.addTag)
      node.parentNode?.insertBefore(wrapper, node)
      wrapper.appendChild(node)
    }
  })
}
