import { describe, expect, it, vi } from 'vitest'

import {
  buildTableModel,
  canMoveColumn,
  canMoveRow,
  deleteColumn,
  deleteRow,
  insertColumnAfter,
  insertRowAfter,
  isMergeableSelection,
  mergeCells,
  moveColumn,
  moveRow,
  normalizeBackgroundTone,
  sanitizeTableCellHTML,
  selectRangeBetween,
  serializeTableModel,
  setCellBackground,
  splitCell,
} from './FlowTable'

const api = {
  blocks: {
    getCurrentBlockIndex: () => 0,
    getBlocksCount: () => 1,
    getBlockByIndex: () => undefined,
  },
} as never

describe('FlowTable model', () => {
  it('loads and saves a legacy plain table unchanged', () => {
    const data = { content: [['a', 'b'], ['1', '2']] }
    const model = buildTableModel(data)
    expect(serializeTableModel(model)).toEqual(data)
  })

  it('defaults an empty table to the configured size', () => {
    const model = buildTableModel(undefined, { rows: 3, cols: 4 })
    expect(model.rowCount).toBe(3)
    expect(model.colCount).toBe(4)
  })

  it('keeps background colors when saving rich cells', () => {
    const model = buildTableModel({ content: [['a', 'b']] })
    const cells = model.rows.flat()
    const next = setCellBackground(model, [cells[0].id], 'mint')
    expect(serializeTableModel(next)).toEqual({
      content: [[{ html: 'a', background: 'mint' }, 'b']],
    })
    expect(normalizeBackgroundTone('mint')).toBe('mint')
    expect(normalizeBackgroundTone('neon')).toBeUndefined()
  })

  it('selects a cell range and merges selected cells', () => {
    const model = buildTableModel({ content: [['a', 'b'], ['c', 'd']] })
    const [a, b, c, d] = model.rows.flat()
    const range = selectRangeBetween(model, a.id, d.id)
    expect(range).toHaveLength(4)
    expect(isMergeableSelection(model, range)).toBe(true)

    const merged = mergeCells(model, [a.id, b.id])
    expect(merged.anchorId).not.toBeNull()
    expect(merged.model.grid[0][0]?.colSpan).toBe(2)
    expect(merged.model.grid[0][0]?.html).toBe('a<br>b')
    expect(merged.model.grid[0][1]).toBe(merged.model.grid[0][0])
    expect(() => c).not.toThrow()
  })

  it('splits a merged cell back into empty cells without losing content', () => {
    const model = buildTableModel({ content: [['a', 'b'], ['c', 'd']] })
    const [a, b] = model.rows.flat()
    const merged = mergeCells(model, [a.id, b.id]).model
    const anchor = merged.grid[0][0]
    expect(anchor?.colSpan).toBe(2)
    const split = splitCell(merged, anchor!.id)
    expect(split.model.grid[0][0]?.html).toBe('a<br>b')
    expect(split.model.grid[0][0]?.colSpan).toBe(1)
    expect(split.model.grid[0][1]).not.toBe(split.model.grid[0][0])
  })

  it('adds and deletes rows and columns', () => {
    const model = buildTableModel({ content: [['a', 'b'], ['c', 'd']] })
    expect(insertRowAfter(model, 0).rowCount).toBe(3)
    expect(insertColumnAfter(model, 0).colCount).toBe(3)
    expect(deleteRow(model, 0).rowCount).toBe(1)
    expect(deleteColumn(model, 0).colCount).toBe(1)
  })

  it('moves rows and columns and blocks moves that split merges', () => {
    const model = buildTableModel({ content: [['a', 'b'], ['c', 'd']] })
    expect(moveRow(model, 1, -1).rows.map((row) => row.map((cell) => cell.html))).toEqual([
      ['c', 'd'],
      ['a', 'b'],
    ])
    expect(moveColumn(model, 1, -1).rows.map((row) => row.map((cell) => cell.html))).toEqual([
      ['b', 'a'],
      ['d', 'c'],
    ])
    expect(canMoveRow(model, 0, -1)).toBe(false)
    expect(canMoveColumn(model, 0, -1)).toBe(false)

    const [a, b] = model.rows.flat()
    const merged = mergeCells(model, [a.id, b.id]).model
    expect(canMoveColumn(merged, 0, 1)).toBe(false)
    expect(canMoveColumn(merged, 1, -1)).toBe(false)
  })

  it('sanitizes pasted cell HTML', () => {
    const html = sanitizeTableCellHTML(
      '<b>bold</b><script>alert(1)</script><a href="javascript:bad">bad</a><a href="#flow-reference?target=n">ref</a><input type="checkbox" checked><img src="/api/files?path=x.png" onerror="x">',
    )
    expect(html).toContain('<b>bold</b>')
    expect(html).not.toContain('script')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('href="#flow-reference?target=n"')
    expect(html).toContain('type="checkbox"')
    expect(html).toContain('checked')
    expect(html).toContain('src="/api/files?path=x.png"')
    expect(html).not.toContain('onerror')
  })

  it('renders cells and toolbar controls and merges selected cells', async () => {
    const { FlowTable } = await import('./FlowTable')
    const tool = new FlowTable({ data: { content: [['a', 'b'], ['c', 'd']] }, api })
    const root = tool.render()
    const cells = root.querySelectorAll<HTMLElement>('.flow-table-cell')
    expect(cells).toHaveLength(4)
    expect(root.querySelector('[data-action="merge-cells"]')).toBeTruthy()
    expect(root.querySelector('.flow-table-swatch[data-background="lilac"]')).toBeTruthy()

    cells[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    cells[1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, shiftKey: true }))
    root.querySelector<HTMLButtonElement>('[data-action="merge-cells"]')!.click()
    expect(root.querySelectorAll('.flow-table-cell')).toHaveLength(3)
    expect(root.querySelector<HTMLTableCellElement>('.flow-table-cell[colspan="2"]')).toBeTruthy()
    root.querySelector<HTMLButtonElement>('.flow-table-swatch[data-background="lilac"]')!.click()
    expect(root.querySelector<HTMLTableCellElement>('.flow-table-cell[colspan="2"]')?.dataset.background).toBe('lilac')
    expect(tool.save()).toEqual({ content: [[{ html: 'a<br>b', background: 'lilac', colSpan: 2 }], ['c', 'd']] })
    vi.restoreAllMocks()
  })
})
