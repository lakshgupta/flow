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
  waitForEditorReady,
  waitForServer,
} from './real-harness'

test('pin a block, list it on the Pinned page, navigate and unpin', async ({ page }) => {
  test.setTimeout(240_000)
  const binary = await ensureFlowBinary()
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-pinned-'))
  const port = await getFreePort()
  const url = `http://127.0.0.1:${port}`
  let server: Awaited<ReturnType<typeof startProcess>> | null = null

  try {
    await initializeWorkspace(binary, workspacePath, port)
    await createNote(binary, workspacePath, {
      file: 'pinned-note',
      graph: 'notes',
      title: 'Pinned note',
      description: 'Pin the second paragraph.',
      body: '# Pinned note\n\nFirst paragraph.\n\nSecond paragraph worth keeping.\n',
    })
    server = startProcess(binary, workspacePath)
    await waitForServer(url, server)

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(url)
    await openDocumentFromTree(page, 'notes', 'pinned-note')
    await waitForEditorReady(page)

    const editor = page.locator(documentBodySelector).first()
    const second = editor.locator('.ce-paragraph', { hasText: 'Second paragraph worth keeping.' }).first()
    await second.click()

    // Opening the document persists freshly minted block metadata.
    await expect.poll(async () => {
      const stored = await readDocument(url, 'notes/pinned-note')
      return JSON.stringify((stored as { blocks?: unknown }).blocks ?? [])
    }, { timeout: 15_000 }).toContain('flowBlock')

    const settings = editor.locator('.ce-toolbar__settings-btn').first()
    await expect(settings).toBeVisible()
    await settings.click()
    await page.screenshot({ path: '/tmp/pinned-menu.png' })
    const pinButton = page.locator('.flow-pin-tune:visible').first()
    await expect(pinButton).toHaveText('Pin')
    await pinButton.click()
    await expect(pinButton).toHaveText('Unpin')

    // The pinned block shows a marker at its start.
    await page.keyboard.press('Escape')
    await page.mouse.move(1200, 200)
    const pinnedBlock = editor.locator('.ce-block.flow-block-pinned').first()
    await expect(pinnedBlock.locator('.flow-pinned-block-marker')).toHaveCount(1)
    await expect(pinnedBlock.locator('.flow-pinned-block-marker')).toHaveCSS('opacity', '1')
    await expect(editor.locator('.flow-pinned-block-marker')).toHaveCount(1)
    await page.screenshot({ path: '/tmp/pinned-marker.png' })

    // Tune metadata must be persisted with the document.
    await expect.poll(async () => {
      const stored = await readDocument(url, 'notes/pinned-note')
      return JSON.stringify((stored as { blocks?: unknown }).blocks ?? [])
    }, { timeout: 15_000 }).toContain('flowBlock')

    await page.getByRole('button', { name: 'Back to content tree' }).click()
    const pinnedRow = page.getByRole('button', { name: /^Pinned/ })
    await expect(pinnedRow).toBeVisible()
    await pinnedRow.click()

    const pinnedSurface = page.locator('.pinned-surface')
    await expect(pinnedSurface).toBeVisible()
    await expect(pinnedSurface.locator('.pinned-row')).toHaveCount(1)
    await expect(pinnedSurface.locator('.pinned-row-snippet')).toHaveText('Second paragraph worth keeping.')
    await expect(pinnedSurface.locator('.pinned-group-heading')).toHaveCount(1)
    await page.screenshot({ path: '/tmp/pinned-page.png' })

    // Clicking the row reopens the note at the block.
    await pinnedSurface.locator('.pinned-row-main').click()
    await waitForEditorReady(page)
    await expect(page.locator(`${documentBodySelector} .ce-paragraph`, { hasText: 'Second paragraph worth keeping.' })).toBeVisible()
    await expect.poll(async () => {
      return page.locator('.ce-block.flow-block-scroll-flash, .ce-block[data-flow-block-id]').count()
    }, { timeout: 10_000 }).toBeGreaterThan(0)
    await expect(page.locator('.ce-block.flow-block-pinned .flow-pinned-block-marker')).toHaveCount(1)

    // Unpin from the list and confirm it is gone after a reload.
    const backToTree = page.getByRole('button', { name: 'Back to content tree' })
    if (await backToTree.isVisible()) await backToTree.click()
    await page.getByRole('button', { name: /^Pinned/ }).click()
    await expect(pinnedSurface.locator('.pinned-row')).toHaveCount(1)
    await pinnedSurface.locator('.pinned-row-unpin').click()
    await expect(pinnedSurface.locator('.pinned-row')).toHaveCount(0)
    await expect(pinnedSurface.locator('.pinned-surface-empty')).toBeVisible()

    await page.reload()
    await page.getByRole('button', { name: /^Pinned/ }).click()
    await expect(page.locator('.pinned-surface-empty')).toBeVisible()
  } finally {
    if (server !== null) await server.stop()
    await rm(workspacePath, { recursive: true, force: true })
  }
})
