/**
 * Flow rich table block tool.
 *
 * Cells keep inline HTML so the global inline toolbar (bold, italic, underline,
 * highlight, references, …) works inside them. Cells also carry layout
 * metadata: a pastel background tone and row/column spans. Legacy tables that
 * store plain `string[][]` content load as ordinary cells and save back as plain
 * strings when no advanced feature is used, so existing documents stay stable.
 */

import type { API, BlockAPI, BlockTool, BlockToolData } from '@editorjs/editorjs'

import {
  setTableCellContentHighlight,
  toggleCellInlineTag,
  type CellInlineTagSpec,
} from './tableCellSelection'

export const TABLE_BACKGROUND_TONES = [
  'rose',
  'peach',
  'amber',
  'lemon',
  'mint',
  'sage',
  'sky',
  'lilac',
  'blush',
] as const

export type TableBackgroundTone = (typeof TABLE_BACKGROUND_TONES)[number]

const TOOLBAR_ICONS: Record<string, string> = {
  'merge-cells': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="7" height="16" rx="1.5"/><rect x="14" y="4" width="7" height="16" rx="1.5"/><path d="M10 12h4M12.5 10.5 14 12l-1.5 1.5"/></svg>',
  'split-cell': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16M9 9l-3 3 3 3M15 9l3 3-3 3"/></svg>',
  'add-row': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 12h18M12 8v8"/></svg>',
  'add-column': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M12 3v18M8 12h8"/></svg>',
  'delete-row': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 12h18M8 8h8"/></svg>',
  'delete-column': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M12 3v18M8 8v8"/></svg>',
  'insert-bullet': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1" fill="currentColor" stroke="none"/></svg>',
  'insert-ordered': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M4 18h2c0-1-2-1.5-2-2.5S5 14 5 15"/></svg>',
  'insert-check': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="m8 12 2.5 2.5L16 9"/></svg>',
  'insert-image': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>',
  'cell-background': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18h1.2a1.8 1.8 0 0 0 0-3.6h-.7a2 2 0 0 1 0-4h2a6.5 6.5 0 0 0 0-10.4A8.7 8.7 0 0 0 12 3Z"/><circle cx="7.5" cy="10.5" r="1" fill="currentColor" stroke="none"/><circle cx="10" cy="7" r="1" fill="currentColor" stroke="none"/><circle cx="14.5" cy="7" r="1" fill="currentColor" stroke="none"/></svg>',
  'clear-content': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 21-4-4a2 2 0 0 1 0-2.8l9.6-9.6a2 2 0 0 1 2.8 0l4.4 4.4a2 2 0 0 1 0 2.8L14 18H7Z"/><path d="m10 11 6 6M14 18h7"/></svg>',
  'move-row-up': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 18h16"/><path d="M12 15V9m0 0-3 3m3-3 3 3"/></svg>',
  'move-row-down': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 18h16"/><path d="M12 9v6m0 0-3-3m3 3 3-3"/></svg>',
  'move-column-left': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="5" height="18" rx="1"/><rect x="15" y="3" width="5" height="18" rx="1"/><path d="M13 12H9m0 0 2-2m-2 2 2 2"/></svg>',
  'move-column-right': '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="5" height="18" rx="1"/><rect x="15" y="3" width="5" height="18" rx="1"/><path d="M11 12h4m0 0-2-2m2 2-2 2"/></svg>',
}

const MULTI_CELL_INLINE_MARKS: Record<string, CellInlineTagSpec> = {
  bold: { addTag: 'b', matchTags: ['b', 'strong'] },
  italic: { addTag: 'i', matchTags: ['i', 'em'] },
  strike: { addTag: 's', matchTags: ['s', 'strike', 'del'] },
  underline: { addTag: 'u', matchTags: ['u'] },
  highlight: { addTag: 'mark', matchTags: ['mark'] },
  inlineCode: { addTag: 'code', matchTags: ['code'] },
}

export interface FlowTableCellData {
  html: string
  background?: TableBackgroundTone
  rowSpan?: number
  colSpan?: number
}

export type FlowTableCellInput = string | FlowTableCellData

export interface FlowTableData extends BlockToolData {
  content?: Array<Array<FlowTableCellInput>>
  withHeadings?: boolean
  stretched?: boolean
}

export interface FlowTableConfig {
  rows?: number
  cols?: number
  upload?: (file: File) => Promise<string>
}

interface CellModel {
  id: string
  html: string
  background?: TableBackgroundTone
  rowSpan: number
  colSpan: number
  row: number
  col: number
}

interface TableModel {
  rows: CellModel[][]
  grid: Array<Array<CellModel | null>>
  rowCount: number
  colCount: number
}

let nextCellId = 0
function makeCellId(): string {
  nextCellId += 1
  return `flow-table-cell-${nextCellId}`
}

function clampSpan(value: unknown): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return 1
  return Math.min(Math.max(Math.trunc(parsed), 1), 50)
}

export function normalizeBackgroundTone(value: unknown): TableBackgroundTone | undefined {
  return typeof value === 'string' && (TABLE_BACKGROUND_TONES as readonly string[]).includes(value)
    ? (value as TableBackgroundTone)
    : undefined
}

function normalizeCellInput(raw: unknown): { html: string; background?: TableBackgroundTone; rowSpan: number; colSpan: number } {
  if (typeof raw === 'string') {
    return { html: raw, rowSpan: 1, colSpan: 1 }
  }
  if (raw !== null && typeof raw === 'object') {
    const fields = raw as Record<string, unknown>
    return {
      html: typeof fields.html === 'string' ? fields.html : '',
      background: normalizeBackgroundTone(fields.background),
      rowSpan: clampSpan(fields.rowSpan),
      colSpan: clampSpan(fields.colSpan),
    }
  }
  return { html: '', rowSpan: 1, colSpan: 1 }
}

function emptyCell(row: number, col: number): CellModel {
  return { id: makeCellId(), html: '', rowSpan: 1, colSpan: 1, row, col }
}

/** Build a positioned model from anchors. Empty slots become empty cells. */
function modelFromAnchors(anchors: CellModel[], rowCount: number, colCount: number): TableModel {
  const safeRows = Math.max(1, rowCount)
  const safeCols = Math.max(1, colCount)
  const grid: Array<Array<CellModel | null>> = Array.from({ length: safeRows }, () =>
    Array<CellModel | null>(safeCols).fill(null),
  )
  const sorted = [...anchors].sort((a, b) => (a.row - b.row) || (a.col - b.col))
  for (const anchor of sorted) {
    const row = Math.min(Math.max(anchor.row, 0), safeRows - 1)
    const col = Math.min(Math.max(anchor.col, 0), safeCols - 1)
    let rowSpan = Math.min(Math.max(anchor.rowSpan, 1), safeRows - row)
    let colSpan = Math.min(Math.max(anchor.colSpan, 1), safeCols - col)
    while (rowSpan > 1 && Array.from({ length: colSpan }, (_, offset) => offset).some((offset) => grid[row + rowSpan - 1]?.[col + offset] != null)) {
      rowSpan -= 1
    }
    while (colSpan > 1 && Array.from({ length: rowSpan }, (_, offset) => offset).some((offset) => grid[row + offset]?.[col + colSpan - 1] != null)) {
      colSpan -= 1
    }
    const cell: CellModel = { ...anchor, row, col, rowSpan, colSpan }
    sorted[sorted.indexOf(anchor)] = cell
    for (let r = row; r < row + rowSpan; r += 1) {
      for (let c = col; c < col + colSpan; c += 1) {
        grid[r][c] = cell
      }
    }
  }

  for (let r = 0; r < safeRows; r += 1) {
    for (let c = 0; c < safeCols; c += 1) {
      if (grid[r][c] === null) {
        const cell = emptyCell(r, c)
        grid[r][c] = cell
        sorted.push(cell)
      }
    }
  }

  const rows: CellModel[][] = Array.from({ length: safeRows }, (_, row) =>
    sorted.filter((cell) => cell.row === row).sort((a, b) => a.col - b.col),
  )
  return { rows, grid, rowCount: safeRows, colCount: safeCols }
}

export function buildTableModel(input: FlowTableData | undefined, defaults: { rows?: number; cols?: number } = {}): TableModel {
  const rawRows = Array.isArray(input?.content) ? input.content : []
  const fallbackRows = Math.max(1, defaults.rows ?? 2)
  const fallbackCols = Math.max(1, defaults.cols ?? 2)
  const hasContent = rawRows.length > 0
  const rowCount = Math.max(hasContent ? rawRows.length : fallbackRows, 1)
  const occupied: Array<Array<CellModel | null>> = Array.from({ length: rowCount }, () => [])
  const anchors: CellModel[] = []
  let maxCols = hasContent ? 1 : fallbackCols

  for (let r = 0; r < rowCount; r += 1) {
    const inputRow = Array.isArray(rawRows[r]) ? rawRows[r] : []
    let c = 0
    for (const rawCell of inputRow) {
      while (occupied[r][c] != null) c += 1
      const normalized = normalizeCellInput(rawCell)
      let rowSpan = Math.min(normalized.rowSpan, rowCount - r)
      let colSpan = normalized.colSpan
      // Shrink spans when legacy or edited data overlaps an existing slot.
      while (colSpan > 1 && Array.from({ length: colSpan - 1 }, (_, offset) => offset + 1).some((offset) => occupied[r][c + offset] != null)) {
        colSpan -= 1
      }
      while (rowSpan > 1) {
        let conflict = false
        for (let rr = r + rowSpan - 1; rr < r + rowSpan; rr += 1) {
          for (let cc = c; cc < c + colSpan; cc += 1) {
            if (occupied[rr]?.[cc] != null) conflict = true
          }
        }
        if (!conflict) break
        rowSpan -= 1
      }
      const cell: CellModel = {
        id: makeCellId(),
        html: normalized.html,
        background: normalized.background,
        rowSpan: Math.max(1, rowSpan),
        colSpan: Math.max(1, colSpan),
        row: r,
        col: c,
      }
      anchors.push(cell)
      for (let rr = r; rr < r + cell.rowSpan; rr += 1) {
        if (occupied[rr] === undefined) occupied[rr] = []
        for (let cc = c; cc < c + cell.colSpan; cc += 1) occupied[rr][cc] = cell
      }
      c += cell.colSpan
      maxCols = Math.max(maxCols, c)
    }
  }

  let model = modelFromAnchors(anchors, rowCount, maxCols)
  if (!hasContent && model.rowCount < fallbackRows) {
    model = addRowsUntil(model, fallbackRows)
  }
  return model
}

function addRowsUntil(model: TableModel, targetRows: number): TableModel {
  let current = model
  while (current.rowCount < targetRows) {
    const anchors = current.rows.flat().map((cell) => ({ ...cell }))
    current = modelFromAnchors(anchors, current.rowCount + 1, current.colCount)
  }
  return current
}

/** True when a cell can be saved back as a legacy plain string. */
function isPlainLegacyCell(cell: CellModel): boolean {
  return cell.background === undefined && cell.rowSpan === 1 && cell.colSpan === 1 && !/<[a-z][^>]*>/i.test(cell.html)
}

export function serializeTableModel(model: TableModel, extras: { withHeadings?: boolean; stretched?: boolean } = {}): FlowTableData {
  const content = model.rows.map((row) => row.map((cell) => {
    if (isPlainLegacyCell(cell)) return cell.html
    const data: FlowTableCellData = { html: cell.html }
    if (cell.background !== undefined) data.background = cell.background
    if (cell.rowSpan > 1) data.rowSpan = cell.rowSpan
    if (cell.colSpan > 1) data.colSpan = cell.colSpan
    return data
  }))
  const data: FlowTableData = { content }
  if (extras.withHeadings === true) data.withHeadings = true
  if (extras.stretched === true) data.stretched = true
  return data
}

export function findCell(model: TableModel, id: string | null): CellModel | undefined {
  if (id === null) return undefined
  return model.rows.flat().find((cell) => cell.id === id)
}

export function selectRangeBetween(model: TableModel, fromId: string, toId: string): string[] {
  const from = findCell(model, fromId)
  const to = findCell(model, toId)
  if (from === undefined || to === undefined) return []
  const minRow = Math.min(from.row, to.row)
  const maxRow = Math.max(from.row + from.rowSpan - 1, to.row + to.rowSpan - 1)
  const minCol = Math.min(from.col, to.col)
  const maxCol = Math.max(from.col + from.colSpan - 1, to.col + to.colSpan - 1)
  return model.rows.flat()
    .filter((cell) =>
      cell.row <= maxRow && cell.row + cell.rowSpan - 1 >= minRow &&
      cell.col <= maxCol && cell.col + cell.colSpan - 1 >= minCol,
    )
    .map((cell) => cell.id)
}

export function isMergeableSelection(model: TableModel, cellIds: Iterable<string>): boolean {
  const selected = new Set(cellIds)
  if (selected.size < 2) return false
  const cells = model.rows.flat().filter((cell) => selected.has(cell.id))
  if (cells.length !== selected.size) return false
  const minRow = Math.min(...cells.map((cell) => cell.row))
  const maxRow = Math.max(...cells.map((cell) => cell.row + cell.rowSpan - 1))
  const minCol = Math.min(...cells.map((cell) => cell.col))
  const maxCol = Math.max(...cells.map((cell) => cell.col + cell.colSpan - 1))
  const seen = new Set<string>()
  for (let r = minRow; r <= maxRow; r += 1) {
    for (let c = minCol; c <= maxCol; c += 1) {
      const cell = model.grid[r]?.[c]
      if (cell == null || !selected.has(cell.id)) return false
      seen.add(cell.id)
    }
  }
  return seen.size === selected.size
}

export function mergeCells(model: TableModel, cellIds: Iterable<string>): { model: TableModel; anchorId: string | null } {
  const selected = new Set(cellIds)
  if (!isMergeableSelection(model, selected)) return { model, anchorId: null }
  const cells = model.rows.flat().filter((cell) => selected.has(cell.id))
  const minRow = Math.min(...cells.map((cell) => cell.row))
  const maxRow = Math.max(...cells.map((cell) => cell.row + cell.rowSpan - 1))
  const minCol = Math.min(...cells.map((cell) => cell.col))
  const maxCol = Math.max(...cells.map((cell) => cell.col + cell.colSpan - 1))
  const anchor = cells.find((cell) => cell.row === minRow && cell.col === minCol) ?? cells[0]
  const ordered = [anchor, ...cells.filter((cell) => cell.id !== anchor.id).sort((a, b) => (a.row - b.row) || (a.col - b.col))]
  const mergedHtml = ordered
    .map((cell) => cell.html.trim())
    .filter((html) => html !== '')
    .join('<br>')
  const nextAnchor: CellModel = {
    ...anchor,
    html: mergedHtml,
    rowSpan: maxRow - minRow + 1,
    colSpan: maxCol - minCol + 1,
    row: minRow,
    col: minCol,
  }
  const anchors = model.rows.flat()
    .filter((cell) => !selected.has(cell.id) || cell.id === anchor.id)
    .map((cell) => (cell.id === anchor.id ? nextAnchor : { ...cell }))
  return { model: modelFromAnchors(anchors, model.rowCount, model.colCount), anchorId: nextAnchor.id }
}

export function splitCell(model: TableModel, cellId: string): { model: TableModel; cellIds: string[] } {
  const target = findCell(model, cellId)
  if (target === undefined || (target.rowSpan === 1 && target.colSpan === 1)) {
    return { model, cellIds: [] }
  }
  const anchors = model.rows.flat()
    .filter((cell) => cell.id !== target.id)
    .map((cell) => ({ ...cell }))
  anchors.push({ ...target, rowSpan: 1, colSpan: 1 })
  const created: string[] = [target.id]
  for (let r = target.row; r < target.row + target.rowSpan; r += 1) {
    for (let c = target.col; c < target.col + target.colSpan; c += 1) {
      if (r === target.row && c === target.col) continue
      const cell = emptyCell(r, c)
      anchors.push(cell)
      created.push(cell.id)
    }
  }
  return { model: modelFromAnchors(anchors, model.rowCount, model.colCount), cellIds: created }
}

export function insertRowAfter(model: TableModel, rowIndex: number): TableModel {
  const insertAt = Math.min(Math.max(rowIndex, 0), model.rowCount - 1) + 1
  const anchors = model.rows.flat().map((cell) => {
    if (cell.row >= insertAt) return { ...cell, row: cell.row + 1 }
    if (cell.row + cell.rowSpan > insertAt) return { ...cell, rowSpan: cell.rowSpan + 1 }
    return { ...cell }
  })
  return modelFromAnchors(anchors, model.rowCount + 1, model.colCount)
}

export function insertColumnAfter(model: TableModel, colIndex: number): TableModel {
  const insertAt = Math.min(Math.max(colIndex, 0), model.colCount - 1) + 1
  const anchors = model.rows.flat().map((cell) => {
    if (cell.col >= insertAt) return { ...cell, col: cell.col + 1 }
    if (cell.col + cell.colSpan > insertAt) return { ...cell, colSpan: cell.colSpan + 1 }
    return { ...cell }
  })
  return modelFromAnchors(anchors, model.rowCount, model.colCount + 1)
}

export function canMoveRow(model: TableModel, rowIndex: number, delta: number): boolean {
  if (delta !== -1 && delta !== 1) return false
  if (!Number.isFinite(rowIndex) || rowIndex < 0 || rowIndex >= model.rowCount) return false
  const next = rowIndex + delta
  if (next < 0 || next >= model.rowCount) return false
  const min = Math.min(rowIndex, next)
  const max = Math.max(rowIndex, next)
  return model.rows.flat().every((cell) =>
    cell.rowSpan === 1 || cell.row + cell.rowSpan - 1 < min || cell.row > max,
  )
}

export function moveRow(model: TableModel, rowIndex: number, delta: number): TableModel {
  if (!canMoveRow(model, rowIndex, delta)) return model
  const next = rowIndex + delta
  const anchors = model.rows.flat().map((cell) => {
    if (cell.row === rowIndex) return { ...cell, row: next }
    if (cell.row === next) return { ...cell, row: rowIndex }
    return { ...cell }
  })
  return modelFromAnchors(anchors, model.rowCount, model.colCount)
}

export function canMoveColumn(model: TableModel, colIndex: number, delta: number): boolean {
  if (delta !== -1 && delta !== 1) return false
  if (!Number.isFinite(colIndex) || colIndex < 0 || colIndex >= model.colCount) return false
  const next = colIndex + delta
  if (next < 0 || next >= model.colCount) return false
  const min = Math.min(colIndex, next)
  const max = Math.max(colIndex, next)
  return model.rows.flat().every((cell) =>
    cell.colSpan === 1 || cell.col + cell.colSpan - 1 < min || cell.col > max,
  )
}

export function moveColumn(model: TableModel, colIndex: number, delta: number): TableModel {
  if (!canMoveColumn(model, colIndex, delta)) return model
  const next = colIndex + delta
  const anchors = model.rows.flat().map((cell) => {
    if (cell.col === colIndex) return { ...cell, col: next }
    if (cell.col === next) return { ...cell, col: colIndex }
    return { ...cell }
  })
  return modelFromAnchors(anchors, model.rowCount, model.colCount)
}

export function deleteRow(model: TableModel, rowIndex: number): TableModel {
  if (model.rowCount <= 1) return model
  const target = Math.min(Math.max(rowIndex, 0), model.rowCount - 1)
  const anchors: CellModel[] = []
  for (const cell of model.rows.flat()) {
    if (cell.row === target) continue
    if (cell.row > target) {
      anchors.push({ ...cell, row: cell.row - 1 })
    } else if (cell.rowSpan > 1 && cell.row + cell.rowSpan > target) {
      anchors.push({ ...cell, rowSpan: cell.rowSpan - 1 })
    } else {
      anchors.push({ ...cell })
    }
  }
  return modelFromAnchors(anchors, model.rowCount - 1, model.colCount)
}

export function deleteColumn(model: TableModel, colIndex: number): TableModel {
  if (model.colCount <= 1) return model
  const target = Math.min(Math.max(colIndex, 0), model.colCount - 1)
  const anchors: CellModel[] = []
  for (const cell of model.rows.flat()) {
    if (cell.col === target) continue
    if (cell.col > target) {
      anchors.push({ ...cell, col: cell.col - 1 })
    } else if (cell.colSpan > 1 && cell.col + cell.colSpan > target) {
      anchors.push({ ...cell, colSpan: cell.colSpan - 1 })
    } else {
      anchors.push({ ...cell })
    }
  }
  return modelFromAnchors(anchors, model.rowCount, model.colCount - 1)
}

export function setCellBackground(model: TableModel, cellIds: Iterable<string>, tone: TableBackgroundTone | null): TableModel {
  const selected = new Set(cellIds)
  for (const cell of model.rows.flat()) {
    if (!selected.has(cell.id)) continue
    if (tone === null) delete cell.background
    else cell.background = tone
  }
  return model
}

const SAFE_HREF = /^(https?:|mailto:|#|\/api\/files\?)/
const ALLOWED_CELL_TAGS = new Set([
  'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'CODE', 'MARK', 'SPAN',
  'A', 'BR', 'UL', 'OL', 'LI', 'INPUT', 'IMG', 'DIV', 'P',
])

function sanitizeNode(node: Node): Node[] {
  if (node.nodeType === Node.TEXT_NODE) return [document.createTextNode(node.textContent ?? '')]
  if (node.nodeType !== Node.ELEMENT_NODE) return []
  const element = node as HTMLElement
  const tag = element.tagName.toUpperCase()
  const children = Array.from(element.childNodes).flatMap(sanitizeNode)
  if (!ALLOWED_CELL_TAGS.has(tag)) return children
  const clean = document.createElement(tag.toLowerCase())
  if (tag === 'A') {
    const href = element.getAttribute('href') ?? ''
    if (SAFE_HREF.test(href)) clean.setAttribute('href', href)
  } else if (tag === 'SPAN') {
    const style = (element.getAttribute('style') ?? '').trim()
    if (/^color:\s*var\(--flow-ink-[a-z0-9-]+\)$/i.test(style)) clean.setAttribute('style', style)
  } else if (tag === 'IMG') {
    const src = element.getAttribute('src') ?? ''
    if (SAFE_HREF.test(src) || src.startsWith('data:image/')) clean.setAttribute('src', src)
    const alt = element.getAttribute('alt')
    if (alt !== null) clean.setAttribute('alt', alt)
  } else if (tag === 'INPUT') {
    if (element.getAttribute('type')?.toLowerCase() !== 'checkbox') return []
    clean.setAttribute('type', 'checkbox')
    if (element.hasAttribute('checked')) clean.setAttribute('checked', '')
    clean.setAttribute('contenteditable', 'false')
  } else if (tag === 'UL') {
    if (element.classList.contains('flow-table-checklist')) clean.classList.add('flow-table-checklist')
  }
  for (const child of children) clean.appendChild(child)
  return [clean]
}

/** Keep only the tags Flow tables render, so pasted external HTML stays safe. */
export function sanitizeTableCellHTML(html: string): string {
  const template = document.createElement('template')
  template.innerHTML = html
  const out = document.createElement('div')
  for (const child of Array.from(template.content.childNodes)) {
    for (const clean of sanitizeNode(child)) out.appendChild(clean)
  }
  return out.innerHTML
}

function syncCheckboxAttributes(root: HTMLElement): void {
  root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach((input) => {
    input.toggleAttribute('checked', input.checked)
  })
}

function insertHTMLAtSelection(html: string): HTMLElement | null {
  const selection = window.getSelection()
  if (selection === null || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  range.deleteContents()
  const fragment = range.createContextualFragment(html)
  const last = fragment.lastChild
  range.insertNode(fragment)
  if (last instanceof Node) {
    const after = document.createRange()
    after.setStartAfter(last)
    after.collapse(true)
    selection.removeAllRanges()
    selection.addRange(after)
  }
  return last instanceof HTMLElement ? last : null
}

function focusEditable(element: HTMLElement, atEnd = false): void {
  element.focus({ preventScroll: true })
  const selection = window.getSelection()
  if (selection === null) return
  const range = document.createRange()
  range.selectNodeContents(element)
  range.collapse(!atEnd)
  selection.removeAllRanges()
  selection.addRange(range)
}

function selectEditableContents(element: HTMLElement): void {
  element.focus({ preventScroll: true })
  const selection = window.getSelection()
  if (selection === null) return
  const range = document.createRange()
  range.selectNodeContents(element)
  selection.removeAllRanges()
  selection.addRange(range)
}

function insertLineBreak(): void {
  const selection = window.getSelection()
  if (selection === null || selection.rangeCount === 0) return
  const range = selection.getRangeAt(0)
  range.deleteContents()
  const br = document.createElement('br')
  range.insertNode(br)
  const editable = br.closest<HTMLElement>('[contenteditable="true"]') ?? br.parentElement ?? document.body
  const tail = document.createRange()
  tail.selectNodeContents(editable)
  tail.setStartAfter(br)
  const hasContentAfter = tail.toString() !== '' || tail.cloneContents().querySelector('*') !== null
  const after = document.createRange()
  if (hasContentAfter) {
    after.setStartAfter(br)
  } else {
    // A trailing <br> in contenteditable acts as the empty-line placeholder;
    // keep a second one after the caret so typing continues on the new line.
    const placeholder = document.createElement('br')
    br.after(placeholder)
    after.setStartBefore(placeholder)
  }
  after.collapse(true)
  selection.removeAllRanges()
  selection.addRange(after)
}

function closestCell(target: EventTarget | null): HTMLTableCellElement | null {
  if (!(target instanceof Element)) return null
  return target.closest<HTMLTableCellElement>('.flow-table-cell')
}

function caretElement(): Element | null {
  const selection = window.getSelection()
  if (selection === null || selection.rangeCount === 0) return null
  const node = selection.anchorNode
  if (node instanceof Element) return node
  return node?.parentElement ?? null
}

function ensureChecklistItem(target: EventTarget | null): HTMLLIElement | null {
  if (!(target instanceof Element)) return null
  return target.closest<HTMLLIElement>('.flow-table-checklist li')
}

/** Insert a list or checklist item inside a table cell from the slash menu. */
export function insertTableCellSlashList(cell: HTMLElement, marker: string): void {
  focusEditable(cell, true)
  if (marker === 'ordered') {
    insertHTMLAtSelection('<ol><li><br></li></ol>')
  } else if (marker === 'check') {
    insertHTMLAtSelection('<ul class="flow-table-checklist"><li><input type="checkbox" contenteditable="false"><span><br></span></li></ul>')
  } else {
    insertHTMLAtSelection('<ul><li><br></li></ul>')
  }
  const item = cell.querySelector<HTMLElement>('li span, li')
  if (item !== null) focusEditable(item, true)
  syncCheckboxAttributes(cell)
  cell.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Insert an uploaded image inside a table cell from the slash menu. */
export function insertTableCellImage(cell: HTMLElement, url: string, alt: string): void {
  const selection = window.getSelection()
  if (selection !== null && selection.rangeCount > 0 && cell.contains(selection.getRangeAt(0).commonAncestorContainer)) {
    insertHTMLAtSelection(`<img src="${url.replace(/"/g, '&quot;')}" alt="${alt.replace(/"/g, '&quot;')}">`)
  } else {
    const img = document.createElement('img')
    img.src = url
    img.alt = alt
    cell.appendChild(img)
  }
  cell.dispatchEvent(new Event('input', { bubbles: true }))
}

export class FlowTable implements BlockTool {
  private readonly api: API
  private readonly readOnly: boolean
  private readonly config: FlowTableConfig
  private model: TableModel
  private withHeadings: boolean
  private stretched: boolean
  private wrapper: HTMLElement | null = null
  private table: HTMLTableElement | null = null
  private toolbar: HTMLElement | null = null
  private colorPicker: HTMLElement | null = null
  private colorTrigger: HTMLButtonElement | null = null
  private fileInput: HTMLInputElement | null = null
  private cellElements = new Map<string, HTMLTableCellElement>()
  private activeCellId: string | null = null
  private selectionAnchorId: string | null = null
  private selectedIds = new Set<string>()
  private pointerDown = false
  private draggingSelection = false
  private multiSelectionPending = false

  private readonly handleWindowMouseUp = (): void => {
    const shouldFinalize = this.multiSelectionPending && this.selectedIds.size > 1 && !this.readOnly
    this.pointerDown = false
    this.draggingSelection = false
    this.multiSelectionPending = false
    if (shouldFinalize) this.finalizeCellSelection()
  }

  private readonly handleDocumentPointerDown = (event: PointerEvent): void => {
    if (this.colorPicker?.dataset.open !== 'true') return
    const target = event.target
    if (target instanceof Node && this.colorPicker.contains(target)) return
    this.setColorMenuOpen(false)
  }

  private readonly handleDocumentClickCapture = (event: MouseEvent): void => {
    if (!this.isActiveMultiSelection()) return
    const target = event.target instanceof Element ? event.target : null
    const item = target?.closest<HTMLElement>('.ce-inline-toolbar [data-item-name]') ?? null
    if (item === null) return
    const action = item.dataset.itemName ?? ''
    if (MULTI_CELL_INLINE_MARKS[action] === undefined) return
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    this.applyCellInlineMark(action)
  }

  private readonly handleDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      this.setColorMenuOpen(false)
      return
    }
    if (!this.isActiveMultiSelection()) return
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return
    const key = event.key.toLowerCase()
    const action = key === 'b' ? 'bold' : key === 'i' ? 'italic' : key === 'u' ? 'underline' : key === 's' && event.shiftKey ? 'strike' : null
    if (action === null) return
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    this.applyCellInlineMark(action)
  }

  static get toolbox() {
    return {
      title: 'Table',
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16M15 4v16"/></svg>',
    }
  }

  static get isReadOnlySupported() {
    return true
  }

  // Without an explicit sanitizer Editor.js cleans nested table strings with
  // the base inline whitelist, which drops <br>, lists, checklist inputs and
  // images from saved cells. Keep the rich cell vocabulary here.
  static get sanitize() {
    return {
      content: {
        b: true,
        strong: true,
        i: true,
        em: true,
        u: true,
        s: true,
        strike: true,
        del: true,
        code: true,
        mark: true,
        br: true,
        p: true,
        div: true,
        span: { style: true },
        a: { href: true },
        img: { src: true, alt: true, style: true },
        ul: { class: true },
        ol: true,
        li: true,
        input: { type: true, checked: true, contenteditable: true },
      },
    }
  }

  constructor({ data, api, config, readOnly }: { data?: FlowTableData; api: API; config?: FlowTableConfig; readOnly?: boolean }) {
    this.api = api
    this.readOnly = readOnly === true
    this.config = config ?? {}
    this.withHeadings = data?.withHeadings === true
    this.stretched = data?.stretched === true
    this.model = buildTableModel(data, { rows: this.config.rows, cols: this.config.cols })
    if (this.model.rows.length > 0 && this.model.rows[0].length > 0) {
      const first = this.model.rows[0][0]
      this.activeCellId = first.id
      this.selectionAnchorId = first.id
      this.selectedIds = new Set([first.id])
    }
  }

  render(): HTMLElement {
    const wrapper = document.createElement('div')
    wrapper.className = 'flow-table-wrap'
    if (this.readOnly) wrapper.classList.add('flow-table-wrap--readonly')

    const toolbar = document.createElement('div')
    toolbar.className = 'flow-table-toolbar'
    toolbar.setAttribute('role', 'toolbar')
    toolbar.setAttribute('aria-label', 'Table tools')
    toolbar.addEventListener('mousedown', (event) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('input[type="file"]') !== null) return
      event.preventDefault()
    })

    const structure = document.createElement('div')
    structure.className = 'flow-table-toolbar-group'
    structure.append(
      this.createButton('Merge cells', 'merge-cells', 'Merge selected cells', () => this.handleMerge()),
      this.createButton('Split cell', 'split-cell', 'Split merged cell', () => this.handleSplit()),
    )
    toolbar.appendChild(structure)

    const grid = document.createElement('div')
    grid.className = 'flow-table-toolbar-group'
    grid.append(
      this.createButton('Add row', 'add-row', 'Add row below', () => this.mutateModel((model) => insertRowAfter(model, this.activeCell()?.row ?? model.rowCount - 1))),
      this.createButton('Add column', 'add-column', 'Add column to the right', () => this.mutateModel((model) => insertColumnAfter(model, this.activeCell()?.col ?? model.colCount - 1))),
      this.createButton('Delete row', 'delete-row', 'Delete row', () => this.mutateModel((model) => deleteRow(model, this.activeCell()?.row ?? model.rowCount - 1))),
      this.createButton('Delete column', 'delete-column', 'Delete column', () => this.mutateModel((model) => deleteColumn(model, this.activeCell()?.col ?? model.colCount - 1))),
      this.createButton('Clear content', 'clear-content', 'Clear selected cell contents', () => this.handleClearContent()),
    )
    toolbar.appendChild(grid)

    const move = document.createElement('div')
    move.className = 'flow-table-toolbar-group'
    move.append(
      this.createButton('Move row up', 'move-row-up', 'Move row up', () => this.handleMoveRow(-1)),
      this.createButton('Move row down', 'move-row-down', 'Move row down', () => this.handleMoveRow(1)),
      this.createButton('Move column left', 'move-column-left', 'Move column left', () => this.handleMoveColumn(-1)),
      this.createButton('Move column right', 'move-column-right', 'Move column right', () => this.handleMoveColumn(1)),
    )
    toolbar.appendChild(move)

    const inserts = document.createElement('div')
    inserts.className = 'flow-table-toolbar-group flow-table-inserts'
    inserts.append(
      this.createButton('Bullet list', 'insert-bullet', 'Insert bullet list in cell', () => this.insertList('bullet')),
      this.createButton('Numbered list', 'insert-ordered', 'Insert numbered list in cell', () => this.insertList('ordered')),
      this.createButton('Checklist', 'insert-check', 'Insert checklist in cell', () => this.insertList('check')),
      this.createButton('Image', 'insert-image', 'Insert image in cell', () => this.fileInput?.click()),
    )
    toolbar.appendChild(inserts)

    const colorPicker = document.createElement('div')
    colorPicker.className = 'flow-table-color-picker'
    colorPicker.dataset.open = 'false'
    const colorTrigger = document.createElement('button')
    colorTrigger.type = 'button'
    colorTrigger.className = 'flow-table-toolbar-button flow-table-color-trigger'
    colorTrigger.dataset.action = 'cell-background'
    colorTrigger.title = 'Cell background color'
    colorTrigger.setAttribute('aria-label', 'Cell background color')
    colorTrigger.setAttribute('aria-haspopup', 'true')
    colorTrigger.setAttribute('aria-expanded', 'false')
    colorTrigger.innerHTML =
      `<span class="flow-table-toolbar-icon">${TOOLBAR_ICONS['cell-background']}</span>` +
      '<span class="flow-table-color-current" aria-hidden="true"></span>' +
      '<svg class="flow-table-color-chevron" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>'
    colorTrigger.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      this.setColorMenuOpen(colorPicker.dataset.open !== 'true')
    })
    const colorMenu = document.createElement('div')
    colorMenu.className = 'flow-table-color-menu'
    colorMenu.setAttribute('role', 'menu')
    colorMenu.setAttribute('aria-label', 'Cell background color')
    const colorTitle = document.createElement('span')
    colorTitle.className = 'flow-table-color-menu-title'
    colorTitle.textContent = 'Cell color'
    colorMenu.appendChild(colorTitle)
    const swatches = document.createElement('div')
    swatches.className = 'flow-table-swatches'
    swatches.append(
      this.createSwatch('No background', null),
      ...TABLE_BACKGROUND_TONES.map((tone) => this.createSwatch(`${tone[0].toUpperCase()}${tone.slice(1)} background`, tone)),
    )
    colorMenu.appendChild(swatches)
    colorPicker.append(colorTrigger, colorMenu)
    toolbar.appendChild(colorPicker)
    this.colorPicker = colorPicker
    this.colorTrigger = colorTrigger
    this.toolbar = toolbar

    const scroller = document.createElement('div')
    scroller.className = 'flow-table-scroll'
    const table = document.createElement('table')
    table.className = 'flow-table'
    scroller.appendChild(table)
    this.table = table

    const fileInput = document.createElement('input')
    fileInput.type = 'file'
    fileInput.accept = 'image/*'
    fileInput.className = 'flow-table-file-input'
    fileInput.hidden = true
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0]
      fileInput.value = ''
      if (file === undefined) return
      void this.handleImageUpload(file)
    })
    this.fileInput = fileInput

    wrapper.append(toolbar, scroller, fileInput)
    this.wrapper = wrapper
    window.addEventListener('mouseup', this.handleWindowMouseUp)
    document.addEventListener('pointerdown', this.handleDocumentPointerDown, true)
    document.addEventListener('click', this.handleDocumentClickCapture, true)
    document.addEventListener('keydown', this.handleDocumentKeyDown, true)
    this.renderTable()
    return wrapper
  }

  save(): FlowTableData {
    this.syncModelFromDOM()
    return serializeTableModel(this.model, { withHeadings: this.withHeadings, stretched: this.stretched })
  }

  /** Editor.js calls `removed()` when the block leaves the document and
   *  `destroy()` when the editor is destroyed; both drop the global listeners. */
  removed(): void {
    this.destroy()
  }

  destroy(): void {
    this.pointerDown = false
    this.draggingSelection = false
    window.removeEventListener('mouseup', this.handleWindowMouseUp)
    document.removeEventListener('pointerdown', this.handleDocumentPointerDown, true)
    document.removeEventListener('click', this.handleDocumentClickCapture, true)
    document.removeEventListener('keydown', this.handleDocumentKeyDown, true)
    setTableCellContentHighlight(this.wrapper, [])
  }

  private setColorMenuOpen(open: boolean): void {
    const picker = this.colorPicker
    const trigger = this.colorTrigger
    if (picker === null || trigger === null) return
    picker.dataset.open = String(open)
    trigger.setAttribute('aria-expanded', String(open))
  }

  private createButton(label: string, action: string, title: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'flow-table-toolbar-button'
    button.title = title
    button.setAttribute('aria-label', title)
    button.dataset.action = action
    const icon = TOOLBAR_ICONS[action]
    if (icon !== undefined) {
      const iconSpan = document.createElement('span')
      iconSpan.className = 'flow-table-toolbar-icon'
      iconSpan.innerHTML = icon
      button.appendChild(iconSpan)
      button.dataset.label = label
    } else {
      button.textContent = label
    }
    button.addEventListener('click', (event) => {
      event.preventDefault()
      onClick()
    })
    return button
  }

  private createSwatch(label: string, tone: TableBackgroundTone | null): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'flow-table-swatch'
    button.dataset.tone = tone ?? ''
    button.title = label
    button.setAttribute('aria-label', label)
    button.setAttribute('role', 'menuitemradio')
    button.setAttribute('aria-checked', 'false')
    if (tone !== null) button.dataset.background = tone
    button.addEventListener('click', (event) => {
      event.preventDefault()
      this.handleBackground(tone)
    })
    return button
  }

  private renderTable(): void {
    const table = this.table
    if (table === null) return
    const hadFocus = this.wrapper?.contains(document.activeElement) === true
    this.cellElements.clear()
    table.replaceChildren()
    const body = document.createElement('tbody')
    for (let r = 0; r < this.model.rowCount; r += 1) {
      const tr = document.createElement('tr')
      for (const cell of this.model.rows[r] ?? []) {
        const td = document.createElement(r === 0 && this.withHeadings ? 'th' : 'td')
        td.className = 'flow-table-cell'
        td.dataset.cellId = cell.id
        td.contentEditable = this.readOnly ? 'false' : 'true'
        td.spellcheck = true
        if (cell.background !== undefined) td.dataset.background = cell.background
        if (cell.rowSpan > 1) td.rowSpan = cell.rowSpan
        if (cell.colSpan > 1) td.colSpan = cell.colSpan
        td.innerHTML = cell.html
        this.bindCell(td, cell)
        this.cellElements.set(cell.id, td)
        tr.appendChild(td)
      }
      body.appendChild(tr)
    }
    table.appendChild(body)
    this.syncSelection()
    if (hadFocus) {
      const active = this.activeCell()
      const activeTd = active === undefined ? undefined : this.cellElements.get(active.id)
      activeTd?.focus({ preventScroll: true })
    }
  }

  private bindCell(td: HTMLTableCellElement, cell: CellModel): void {
    td.addEventListener('input', () => {
      const previousHtml = cell.html
      syncCheckboxAttributes(td)
      cell.html = td.innerHTML
      const nowEmpty = td.textContent === '' && td.querySelector('img, input, ul, ol') === null
      this.notifyChange(previousHtml !== cell.html && nowEmpty)
    })
    td.addEventListener('change', (event) => {
      const target = event.target as HTMLElement | null
      if (target instanceof HTMLInputElement && target.type === 'checkbox') {
        target.toggleAttribute('checked', target.checked)
        cell.html = td.innerHTML
        this.notifyChange(true)
      }
    })
    td.addEventListener('keydown', (event) => this.handleCellKeyDown(event, td, cell))
    td.addEventListener('paste', (event) => this.handleCellPaste(event, td, cell))
    td.addEventListener('focusin', () => {
      if (this.activeCellId !== cell.id) {
        this.activeCellId = cell.id
        if (!this.selectedIds.has(cell.id)) {
          this.selectionAnchorId = cell.id
          this.selectedIds = new Set([cell.id])
        }
        this.syncSelection()
      }
    })
    td.addEventListener('mousedown', (event) => {
      if (this.readOnly || event.button !== 0) return
      if (event.shiftKey) {
        event.preventDefault()
        this.selectionAnchorId = this.selectionAnchorId ?? cell.id
        this.selectedIds = new Set(selectRangeBetween(this.model, this.selectionAnchorId, cell.id))
        this.activeCellId = cell.id
        this.multiSelectionPending = true
        this.syncSelection()
        return
      }
      this.pointerDown = true
      this.draggingSelection = false
      this.multiSelectionPending = false
      this.selectionAnchorId = cell.id
      this.activeCellId = cell.id
      this.selectedIds = new Set([cell.id])
      this.syncSelection()
    })
    td.addEventListener('mouseover', () => {
      if (!this.pointerDown || this.readOnly) return
      if (this.selectionAnchorId === null || this.selectionAnchorId === cell.id) return
      this.draggingSelection = true
      this.multiSelectionPending = true
      window.getSelection()?.removeAllRanges()
      this.selectedIds = new Set(selectRangeBetween(this.model, this.selectionAnchorId, cell.id))
      this.syncSelection()
    })
    td.addEventListener('mouseup', () => {
      this.pointerDown = false
      this.draggingSelection = false
    })
  }

  private handleCellKeyDown(event: KeyboardEvent, td: HTMLTableCellElement, cell: CellModel): void {
    if (event.key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      this.moveCellFocus(cell.id, event.shiftKey ? -1 : 1)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      if (this.readOnly) return
      const caret = caretElement()
      const checklistItem = ensureChecklistItem(caret)
      if (checklistItem !== null) {
        const next = document.createElement('li')
        const checkbox = document.createElement('input')
        checkbox.type = 'checkbox'
        checkbox.setAttribute('contenteditable', 'false')
        const span = document.createElement('span')
        span.appendChild(document.createElement('br'))
        next.append(checkbox, span)
        checklistItem.after(next)
        focusEditable(span, true)
        cell.html = td.innerHTML
        this.notifyChange(true)
        return
      }
      const listItem = caret?.closest<HTMLLIElement>('li') ?? null
      if (listItem !== null) {
        const next = document.createElement('li')
        next.appendChild(document.createElement('br'))
        listItem.after(next)
        focusEditable(next, true)
      } else {
        insertLineBreak()
      }
      cell.html = td.innerHTML
      this.notifyChange(true)
      return
    }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      if (this.selectedIds.size > 1) {
        event.preventDefault()
        event.stopPropagation()
        if (!this.readOnly) this.clearSelectedContent()
        return
      }
      event.stopPropagation()
    }
  }

  private handleCellPaste(event: ClipboardEvent, td: HTMLTableCellElement, cell: CellModel): void {
    if (this.readOnly) return
    event.preventDefault()
    const html = event.clipboardData?.getData('text/html') ?? ''
    const plain = event.clipboardData?.getData('text/plain') ?? ''
    const safe = sanitizeTableCellHTML(html !== '' ? html : plain)
    insertHTMLAtSelection(safe)
    syncCheckboxAttributes(td)
    cell.html = td.innerHTML
    this.notifyChange(true)
  }

  private moveCellFocus(fromId: string, delta: number): void {
    const cells = this.model.rows.flat()
    const index = cells.findIndex((cell) => cell.id === fromId)
    if (index < 0) return
    const next = cells[(index + delta + cells.length) % cells.length]
    if (next === undefined) return
    this.activeCellId = next.id
    this.selectionAnchorId = next.id
    this.selectedIds = new Set([next.id])
    this.syncSelection()
    const td = this.cellElements.get(next.id)
    if (td !== undefined) focusEditable(td, delta < 0)
  }

  private activeCell(): CellModel | undefined {
    return findCell(this.model, this.activeCellId)
  }

  private selectedCells(): CellModel[] {
    return this.model.rows.flat().filter((cell) => this.selectedIds.has(cell.id))
  }

  private syncSelection(): void {
    for (const [id, td] of this.cellElements) {
      td.classList.toggle('flow-table-cell-selected', this.selectedIds.has(id))
      td.classList.toggle('flow-table-cell-active', id === this.activeCellId)
    }
    const wrapper = this.wrapper
    if (wrapper !== null) {
      const multi = this.selectedIds.size > 1
      wrapper.classList.toggle('flow-table-wrap--multi-selected', multi)
      const selectedTds = multi
        ? this.selectedCells()
          .map((cell) => this.cellElements.get(cell.id))
          .filter((td): td is HTMLTableCellElement => td !== undefined)
        : []
      setTableCellContentHighlight(wrapper, selectedTds)
    }
    this.syncToolbar()
  }

  private isActiveMultiSelection(): boolean {
    if (this.selectedIds.size < 2 || this.wrapper === null) return false
    const selection = window.getSelection()
    if (selection === null || selection.rangeCount === 0) return false
    const anchor = selection.anchorNode
    return anchor !== null && this.wrapper.contains(anchor)
  }

  private finalizeCellSelection(): void {
    const active = this.activeCell()
    const td = active === undefined ? undefined : this.cellElements.get(active.id)
    if (active === undefined || td === undefined || this.readOnly) return
    selectEditableContents(td)
    this.syncSelection()
    window.setTimeout(() => {
      if (!td.isConnected || this.selectedIds.size < 2) return
      td.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    }, 0)
  }

  private applyCellInlineMark(action: string): void {
    if (this.readOnly) return
    const spec = MULTI_CELL_INLINE_MARKS[action]
    if (spec === undefined) return
    const pairs = this.selectedCells()
      .map((cell) => ({ cell, td: this.cellElements.get(cell.id) }))
      .filter((pair): pair is { cell: CellModel; td: HTMLTableCellElement } => pair.td !== undefined)
    if (pairs.length < 2) return
    this.syncModelFromDOM()
    toggleCellInlineTag(pairs.map((pair) => pair.td), spec)
    for (const pair of pairs) pair.cell.html = pair.td.innerHTML
    const active = this.activeCell()
    const activeTd = active === undefined ? undefined : this.cellElements.get(active.id)
    if (activeTd !== undefined) selectEditableContents(activeTd)
    this.syncSelection()
    this.notifyChange(true)
  }

  private clearSelectedContent(): void {
    if (this.readOnly || this.selectedIds.size === 0) return
    this.syncModelFromDOM()
    for (const cell of this.selectedCells()) {
      cell.html = ''
      const td = this.cellElements.get(cell.id)
      if (td !== undefined) td.replaceChildren()
    }
    const active = this.activeCell()
    const activeTd = active === undefined ? undefined : this.cellElements.get(active.id)
    if (activeTd !== undefined) focusEditable(activeTd, false)
    this.syncSelection()
    this.notifyChange(true)
  }

  private handleClearContent(): void {
    this.clearSelectedContent()
  }

  private syncToolbar(): void {
    const toolbar = this.toolbar
    if (toolbar === null) return
    const selected = this.selectedCells()
    const mergeable = isMergeableSelection(this.model, this.selectedIds)
    const single = selected.length === 1 ? selected[0] : undefined
    const canSplit = single !== undefined && (single.rowSpan > 1 || single.colSpan > 1)
    const setDisabled = (action: string, disabled: boolean) => {
      const button = toolbar.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)
      if (button !== null) button.disabled = disabled || this.readOnly
    }
    const active = this.activeCell()
    setDisabled('merge-cells', !mergeable)
    setDisabled('split-cell', !canSplit)
    setDisabled('clear-content', selected.length === 0)
    setDisabled('move-row-up', active === undefined || !canMoveRow(this.model, active.row, -1))
    setDisabled('move-row-down', active === undefined || !canMoveRow(this.model, active.row, 1))
    setDisabled('move-column-left', active === undefined || !canMoveColumn(this.model, active.col, -1))
    setDisabled('move-column-right', active === undefined || !canMoveColumn(this.model, active.col, 1))
    setDisabled('insert-bullet', single === undefined)
    setDisabled('insert-ordered', single === undefined)
    setDisabled('insert-check', single === undefined)
    setDisabled('insert-image', single === undefined)
    const activeTone = selected.length > 0 && selected.every((cell) => cell.background === selected[0].background)
      ? selected[0].background ?? null
      : undefined
    toolbar.querySelectorAll<HTMLButtonElement>('.flow-table-swatch').forEach((button) => {
      const tone = normalizeBackgroundTone(button.dataset.background) ?? null
      const active = activeTone !== undefined && tone === activeTone
      button.classList.toggle('flow-table-swatch-active', active)
      button.setAttribute('aria-checked', String(active))
    })
    const current = this.colorTrigger?.querySelector<HTMLElement>('.flow-table-color-current')
    if (current !== null && current !== undefined) {
      if (activeTone === undefined || activeTone === null) delete current.dataset.background
      else current.dataset.background = activeTone
    }
    this.colorTrigger?.classList.toggle('flow-table-toolbar-button-active', activeTone !== undefined && activeTone !== null)
  }

  private handleMoveRow(delta: -1 | 1): void {
    const active = this.activeCell()
    if (active === undefined) return
    this.mutateModel((model) => moveRow(model, active.row, delta))
  }

  private handleMoveColumn(delta: -1 | 1): void {
    const active = this.activeCell()
    if (active === undefined) return
    this.mutateModel((model) => moveColumn(model, active.col, delta))
  }

  private handleMerge(): void {
    this.multiSelectionPending = false
    const result = mergeCells(this.model, this.selectedIds)
    if (result.anchorId === null) return
    this.model = result.model
    this.activeCellId = result.anchorId
    this.selectionAnchorId = result.anchorId
    this.selectedIds = new Set([result.anchorId])
    this.renderTable()
    this.notifyChange(true)
  }

  private handleSplit(): void {
    this.multiSelectionPending = false
    const active = this.activeCellId
    if (active === null) return
    const result = splitCell(this.model, active)
    if (result.cellIds.length === 0) return
    this.model = result.model
    this.activeCellId = result.cellIds[0]
    this.selectionAnchorId = result.cellIds[0]
    this.selectedIds = new Set([result.cellIds[0]])
    this.renderTable()
    this.notifyChange(true)
  }

  private handleBackground(tone: TableBackgroundTone | null): void {
    if (this.readOnly) return
    this.setColorMenuOpen(false)
    this.syncModelFromDOM()
    this.model = setCellBackground(this.model, this.selectedIds, tone)
    for (const cell of this.selectedCells()) {
      const td = this.cellElements.get(cell.id)
      if (td === undefined) continue
      if (tone === null) delete td.dataset.background
      else td.dataset.background = tone
    }
    this.syncToolbar()
    this.notifyChange(true)
  }

  private insertList(marker: 'bullet' | 'ordered' | 'check'): void {
    this.multiSelectionPending = false
    const active = this.activeCell()
    const td = active === undefined ? undefined : this.cellElements.get(active.id)
    if (active === undefined || td === undefined || this.readOnly) return
    const selection = window.getSelection()
    const inActiveCell = selection !== null && selection.rangeCount > 0 && td.contains(selection.getRangeAt(0).commonAncestorContainer)
    if (!inActiveCell) focusEditable(td, true)
    if (marker === 'bullet') {
      insertHTMLAtSelection('<ul><li><br></li></ul>')
    } else if (marker === 'ordered') {
      insertHTMLAtSelection('<ol><li><br></li></ol>')
    } else {
      insertHTMLAtSelection('<ul class="flow-table-checklist"><li><input type="checkbox" contenteditable="false"><span><br></span></li></ul>')
    }
    const listItem = td.querySelector<HTMLElement>('li span, li')
    if (listItem !== null) focusEditable(listItem, true)
    syncCheckboxAttributes(td)
    active.html = td.innerHTML
    this.notifyChange(true)
  }

  private async handleImageUpload(file: File): Promise<void> {
    const active = this.activeCell()
    const td = active === undefined ? undefined : this.cellElements.get(active.id)
    if (active === undefined || td === undefined || this.config.upload === undefined) return
    try {
      const url = await this.config.upload(file)
      const selection = window.getSelection()
      if (selection !== null && selection.rangeCount > 0 && td.contains(selection.getRangeAt(0).commonAncestorContainer)) {
        insertHTMLAtSelection(`<img src="${url.replace(/"/g, '&quot;')}" alt="${file.name.replace(/"/g, '&quot;')}">`)
      } else {
        const img = document.createElement('img')
        img.src = url
        img.alt = file.name
        td.appendChild(img)
      }
      active.html = td.innerHTML
      this.notifyChange(true)
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[flow] table image upload failed', { name: file.name, error })
    }
  }

  private mutateModel(transform: (model: TableModel) => TableModel): void {
    if (this.readOnly) return
    this.multiSelectionPending = false
    this.syncModelFromDOM()
    const previousActive = this.activeCell()
    const next = transform(this.model)
    if (next === this.model) return
    this.model = next
    const preserved = previousActive === undefined ? undefined : findCell(next, previousActive.id)
    const anchorRow = Math.min(previousActive?.row ?? 0, next.rowCount - 1)
    const anchorCol = Math.min(previousActive?.col ?? 0, next.colCount - 1)
    const fallback = preserved ?? next.grid[anchorRow]?.[anchorCol] ?? next.rows[0]?.[0]
    if (fallback !== undefined) {
      this.activeCellId = fallback.id
      this.selectionAnchorId = fallback.id
      this.selectedIds = new Set([fallback.id])
    }
    this.renderTable()
    this.notifyChange(true)
  }

  private syncModelFromDOM(): void {
    for (const cell of this.model.rows.flat()) {
      const td = this.cellElements.get(cell.id)
      if (td === undefined) continue
      syncCheckboxAttributes(td)
      cell.html = td.innerHTML
    }
  }

  private notifyChange(snapshot = false): void {
    const wrapper = this.wrapper
    if (wrapper === null) return
    const current = this.api.blocks.getCurrentBlockIndex()
    const currentBlock = this.api.blocks.getBlockByIndex(current)
    if (currentBlock?.holder.contains(wrapper)) {
      currentBlock.dispatchChange()
    } else {
      for (let index = 0; index < this.api.blocks.getBlocksCount(); index += 1) {
        const block = this.api.blocks.getBlockByIndex(index) as BlockAPI | undefined
        if (block?.holder.contains(wrapper)) {
          block.dispatchChange()
          break
        }
      }
    }
    if (snapshot) this.requestUndoSnapshot()
  }

  private requestUndoSnapshot(): void {
    this.wrapper?.dispatchEvent(new CustomEvent('flow:editor-undo-snapshot', { bubbles: true }))
  }
}
