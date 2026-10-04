import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import {
  createNote,
  documentBodySelector,
  ensureFlowBinary,
  getFreePort,
  openDocumentFromTree,
  readDocument,
  runFlow,
  startProcess,
  waitForEditorReady,
  waitForServer,
  type CreatedNote,
  type FlowBlock,
} from './real-harness'

/**
 * Real-browser suite for multi-item list selection.
 *
 * `nested-list` renders one `contenteditable` per item, and no browser lets a
 * selection cross an editing-host boundary — a native drag is clamped to the
 * item it started in. So the editor shell owns the run instead (see
 * `lib/listSelection.ts` and docs/architecture.md, "Multi-item list
 * selection"). Only a browser can answer the questions here: whether a real
 * drag reaches the shell, whether the run it builds paints all its items, and
 * whether the inline toolbar then acts on every one of them.
 *
 * The one thing a browser will *not* do is report a cross-host run as text:
 * `getSelection().toString()` returns only the anchor item's text no matter how
 * the selection was made, so the run is asserted through the items themselves.
 */

const BODY = `List selection target.

- alpha item
- bravo item
- charlie item
`

const ITEMS = `${documentBodySelector} .cdx-nested-list__item`
const RUN_ITEM = `${ITEMS}[data-flow-list-selected]`
const ITEM_CONTENT = `${documentBodySelector} .cdx-nested-list__item-content`

function inlineToolbar(page: Page) {
  return page.locator(`${documentBodySelector} .ce-inline-toolbar`)
}

/** Start a workspace with one note open, ready for a list interaction. */
async function startWorkspace(
  page: Page,
  note: { file: string; title: string; body: string },
): Promise<{ url: string; note: CreatedNote; cleanup: () => Promise<void> }> {
  const binaryPath = await ensureFlowBinary()
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-list-'))
  const port = await getFreePort()
  const url = `http://127.0.0.1:${port}`

  await runFlow(binaryPath, workspacePath, ['init'])
  await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])
  const created = await createNote(binaryPath, workspacePath, {
    ...note,
    graph: 'graph1',
    description: 'List selection',
  })

  const server = startProcess(binaryPath, workspacePath)
  await waitForServer(url, server)

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(url)
  await openDocumentFromTree(page, 'graph1', note.file)
  await waitForEditorReady(page)
  await expect(page.locator(ITEMS)).toHaveCount(3)

  return {
    url,
    note: created,
    cleanup: async () => {
      await server.stop()
      await rm(workspacePath, { recursive: true, force: true })
    },
  }
}

/** The `nested-list` block's items as stored (content HTML only). */
function listItemContents(blocks: FlowBlock[]): string[] {
  const list = blocks.find((block) => block.type === 'nested-list')
  const items = (list?.data?.items ?? []) as { content?: unknown }[]
  return items.map((item) => String(item.content ?? ''))
}

/**
 * Drag from inside the first item down into the last one, the way a reader
 * selects a run.
 */
async function dragAcrossItems(page: Page, from: number, to: number): Promise<void> {
  const items = page.locator(ITEMS)
  const start = await items.nth(from).boundingBox()
  const end = await items.nth(to).boundingBox()
  if (start === null || end === null) throw new Error('a list item has no box to drag from')

  await page.mouse.move(start.x + 8, start.y + start.height / 2)
  await page.mouse.down()
  // A first small move starts the gesture inside the anchor item, then the
  // pointer crosses the sibling items on its way down.
  await page.mouse.move(start.x + 60, start.y + start.height / 2, { steps: 3 })
  await page.mouse.move(end.x + 60, end.y + end.height / 2, { steps: 10 })
  await page.mouse.up()
}

test.describe('Multi-item list selection with a real backend', () => {
  test.describe.configure({ mode: 'serial' })

  test.skip(({ browserName }) => browserName !== 'chromium', 'Validated in Chromium')

  test('selects a whole run of items and applies a mark to every one', async ({ page }) => {
    test.setTimeout(300_000)

    const workspace = await startWorkspace(page, {
      file: 'list-run',
      title: 'List Run',
      body: BODY,
    })

    try {
      await dragAcrossItems(page, 0, 2)

      // The run is every item the drag crossed, and each item is marked as part
      // of it — this is the machine-readable run, because the browser reports
      // only the anchor item's text for a cross-host selection.
      await expect(page.locator(RUN_ITEM)).toHaveCount(3)
      const coverage = await page.evaluate(() => {
        const selection = window.getSelection()
        const range = selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
        const items = Array.from(document.querySelectorAll('[data-flow-list-selected]'))
        return {
          collapsed: selection?.isCollapsed ?? true,
          covered: range === null ? [] : items.map((item) => range.intersectsNode(item)),
          runText: items.map((item) => item.textContent).join('|'),
          // Documented browser behaviour, not an implementation choice: a
          // selection spanning editing hosts reports only the anchor host.
          reported: selection?.toString() ?? '',
        }
      })
      expect(coverage.collapsed).toBe(false)
      expect(coverage.covered).toEqual([true, true, true])
      expect(coverage.runText).toBe('alpha item|bravo item|charlie item')
      expect(coverage.reported).toContain('alpha item')

      // 1. Highlight. One activation marks all three items, which is only
      // possible because the tool splits the range at each editing host — a
      // single host-spanning `insertNode` would lift the whole `<li>` list into
      // the mark and the list tool would lose every item.
      const toolbar = inlineToolbar(page)
      await expect(toolbar.locator('[data-item-name="highlight"]')).toBeVisible({ timeout: 15_000 })
      await toolbar.locator('[data-item-name="highlight"]').click()

      await expect(page.locator(`${ITEM_CONTENT} > mark`)).toHaveCount(3)
      await expect
        .poll(async () => listItemContents((await readDocument(workspace.url, workspace.note.id)).blocks))
        .toEqual([
          '<mark>alpha item</mark>',
          '<mark>bravo item</mark>',
          '<mark>charlie item</mark>',
        ])

      // 2. Bold, an Editor.js `execCommand` tool. `execCommand` clamps to the
      // anchor host, so the shell fans the command out one item at a time.
      await expect(toolbar.locator('[data-item-name="bold"]')).toBeVisible({ timeout: 15_000 })
      await toolbar.locator('[data-item-name="bold"]').click()

      await expect
        .poll(async () => listItemContents((await readDocument(workspace.url, workspace.note.id)).blocks))
        .toMatchObject([
          expect.stringContaining('<b>'),
          expect.stringContaining('<b>'),
          expect.stringContaining('<b>'),
        ])
      const bolded = listItemContents((await readDocument(workspace.url, workspace.note.id)).blocks)
      // Every item kept its highlight too: the two marks were applied item by
      // item, not on top of one another.
      for (const content of bolded) expect(content).toContain('<mark>')
    } finally {
      await workspace.cleanup()
    }
  })

  test('keeps per-item list editing working after a run selection', async ({ page }) => {
    test.setTimeout(300_000)

    const workspace = await startWorkspace(page, {
      file: 'list-editing',
      title: 'List Editing',
      body: BODY,
    })

    try {
      // A run selection must not change how a single item behaves.
      await dragAcrossItems(page, 0, 2)
      await expect(page.locator(RUN_ITEM)).toHaveCount(3)

      // Pressing inside one item ends the run and places a normal caret there.
      await page.locator(ITEM_CONTENT).nth(1).click()
      await expect(page.locator(RUN_ITEM)).toHaveCount(0)

      // Enter at the end of an item splits it: a new empty item follows, and
      // Backspace on that empty item removes it again (the tool's documented
      // backspace behaviour).
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
      await expect(page.locator(ITEMS)).toHaveCount(4)
      await page.keyboard.press('Backspace')
      await expect(page.locator(ITEMS)).toHaveCount(3)
      await expect
        .poll(async () => listItemContents((await readDocument(workspace.url, workspace.note.id)).blocks))
        .toEqual(['alpha item', 'bravo item', 'charlie item'])

      // Enter and typing still work: the new item takes its text and reaches the
      // store.
      await page.keyboard.press('Enter')
      await page.keyboard.type('delta item')
      await expect(page.locator(ITEMS)).toHaveCount(4)
      await expect
        .poll(async () => listItemContents((await readDocument(workspace.url, workspace.note.id)).blocks))
        .toEqual(['alpha item', 'bravo item', 'delta item', 'charlie item'])

      // A drag inside one item is still a normal single-host text selection: it
      // must not become a run.
      const word = await page.evaluate(() => {
        const content = document.querySelectorAll('.cdx-nested-list__item-content')[0]
        const rect = content.getBoundingClientRect()
        return { x: rect.left, y: rect.top + rect.height / 2, height: rect.height, right: rect.left + 30 }
      })
      await page.mouse.move(word.x + 2, word.y)
      await page.mouse.down()
      await page.mouse.move(word.right + 20, word.y, { steps: 5 })
      await page.mouse.up()
      await expect(page.locator(RUN_ITEM)).toHaveCount(0)
      const within = await page.evaluate(() => window.getSelection()?.toString() ?? '')
      expect(within.length).toBeGreaterThan(0)
      expect('alpha item').toContain(within)
    } finally {
      await workspace.cleanup()
    }
  })
})
