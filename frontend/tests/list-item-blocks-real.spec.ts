import { expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  createNote,
  documentBodySelector,
  ensureFlowBinary,
  getFreePort,
  initializeWorkspace,
  openDocumentFromTree,
  readDocument,
  startProcess,
  waitForServer,
} from './real-harness'

test('one block per list item, with indent, pin and collapse', async ({ page }) => {
  test.setTimeout(240_000)
  const binary = await ensureFlowBinary()
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-list-items-'))
  const port = await getFreePort()
  const url = `http://127.0.0.1:${port}`
  let server: Awaited<ReturnType<typeof startProcess>> | null = null

  try {
    await initializeWorkspace(binary, workspacePath, port)
    await createNote(binary, workspacePath, {
      file: 'list-items',
      graph: 'notes',
      title: 'List items',
      description: 'Each item is a block.',
      body: '# List items\n\n- alpha\n- beta\n\n- [ ] task one\n- [x] task two\n\n- ▾ toggle\n  - hidden child\n',
    })
    server = startProcess(binary, workspacePath)
    await waitForServer(url, server)

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(url)
    await openDocumentFromTree(page, 'notes', 'list-items')
    const editor = page.locator(documentBodySelector).first()
    await expect(editor.locator('.flow-list-item').first()).toBeVisible({ timeout: 20_000 })
    // alpha, beta, task one, task two, toggle, hidden child.
    await expect(editor.locator('.flow-list-item')).toHaveCount(6)
    await expect(editor.locator('.ce-block')).toHaveCount(7)

    // Each item's text is its own block; ordered numbering is derived.
    const alphaBlock = editor.locator('.ce-block', { hasText: 'alpha' }).first()
    await expect(alphaBlock.locator('.flow-list-item-text')).toHaveText('alpha')

    // Enter creates a sibling block; Tab indents it (and shows data-depth).
    await alphaBlock.locator('.flow-list-item-text').click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('gamma')
    await expect(editor.locator('.flow-list-item-text')).toHaveCount(7)
    await page.keyboard.press('Tab')
    await expect(editor.locator('.flow-list-item[data-depth="1"]')).toHaveCount(2)

    // Shift+Tab outdents the item (and its subtree) back to the top level.
    const gamma = editor.locator('.ce-block', { hasText: 'gamma' }).first()
    await gamma.locator('.flow-list-item-text').click()
    await page.keyboard.press('Shift+Tab')
    await expect(editor.locator('.flow-list-item[data-depth="1"]')).toHaveCount(1)
    await page.keyboard.press('Tab')
    await expect(editor.locator('.flow-list-item[data-depth="1"]')).toHaveCount(2)

    // The same keys indent checklist and toggle items.
    const taskOneItem = editor.locator('.ce-block', { hasText: 'task one' }).first().locator('.flow-list-item')
    await editor.locator('.ce-block', { hasText: 'task one' }).first().locator('.flow-list-item-text').click()
    await page.keyboard.press('Tab')
    await expect(taskOneItem).toHaveAttribute('data-depth', '1')
    await page.keyboard.press('Shift+Tab')
    await expect(taskOneItem).toHaveAttribute('data-depth', '0')

    const toggleBlock = editor.locator('.ce-block', { hasText: 'toggle' }).first()
    const toggleItem = toggleBlock.locator('.flow-list-item')
    await toggleBlock.locator('.flow-list-item-text').click()
    await page.keyboard.press('Tab')
    await expect(toggleItem).toHaveAttribute('data-depth', '1')
    await page.keyboard.press('Shift+Tab')
    await expect(toggleItem).toHaveAttribute('data-depth', '0')

    // Checklist state is per item.
    const taskOne = editor.locator('.ce-block', { hasText: 'task one' }).first()
    await taskOne.locator('.flow-list-item-checkbox').click()
    await expect(taskOne.locator('.flow-list-item')).toHaveClass(/flow-list-item--checked/)

    // A collapsed toggle hides its descendants.
    const toggle = editor.locator('.ce-block', { hasText: 'toggle' }).first()
    await toggle.locator('.flow-list-item-chevron').click()
    const hiddenChild = editor.locator('.ce-block', { hasText: 'hidden child' }).first()
    await expect(hiddenChild).toBeHidden()
    await page.screenshot({ path: '/tmp/list-items.png' })

    // Persist and reload: the item blocks, depth, checked and collapsed state survive.
    await page.waitForTimeout(1200)
    const stored = await readDocument(url, 'notes/list-items')
    expect(JSON.stringify(stored)).toContain('"list-item"')
    await page.reload()
    await openDocumentFromTree(page, 'notes', 'list-items')
    await expect(page.locator(`${documentBodySelector} .flow-list-item`).first()).toBeVisible({ timeout: 20_000 })
    await expect(page.locator(`${documentBodySelector} .flow-list-item`)).toHaveCount(7)
    await expect(page.locator(`${documentBodySelector} .flow-list-item[data-depth="1"]`)).toHaveCount(2)
    await expect(page.locator(`${documentBodySelector} .flow-list-item--checked`)).toHaveCount(2)
    await expect(page.locator(`${documentBodySelector} .ce-block`, { hasText: 'hidden child' }).first()).toBeHidden()

    // Pinning one item pins that item only, and its row is labelled as a list item.
    const alpha = page.locator(`${documentBodySelector} .ce-block`, { hasText: 'alpha' }).first()
    await alpha.locator('.flow-list-item-text').click()
    const settings = page.locator('.ce-toolbar__settings-btn').first()
    await expect(settings).toBeVisible()
    await settings.click()
    await page.locator('.flow-pin-tune:visible').first().click()
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: 'Back to content tree' }).click()
    await page.getByRole('button', { name: /^Pinned/ }).click()
    const pinnedSurface = page.locator('.pinned-surface')
    await expect(pinnedSurface).toBeVisible()
    await expect(pinnedSurface.locator('.pinned-row')).toHaveCount(1)
    await expect(pinnedSurface.locator('.pinned-row-snippet')).toHaveText('alpha')
    await expect(pinnedSurface.locator('.pinned-row')).toContainText('List item')
  } finally {
    if (server !== null) await server.stop()
    await rm(workspacePath, { recursive: true, force: true })
  }
})
