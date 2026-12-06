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

/**
 * A save queued behind an in-flight save used to carry the document revision it
 * was enqueued with. When a keystroke's autosave and a flush (opening the
 * properties pane flushes pending saves) both ran, the second PUT sent the
 * pre-save base, and the store rejected our own previous write as a conflict —
 * the "changed by another writer" banner with no other writer involved.
 *
 * Moving the caret must not dispatch a save at all, and a save that races a
 * flush must be based on the revision we last committed.
 */
test('cursor movement and a save racing a flush never report a false conflict', async ({ page }) => {
  test.setTimeout(180_000)

  const binary = await ensureFlowBinary()
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-autosave-conflict-'))
  const port = await getFreePort()
  const url = `http://127.0.0.1:${port}`
  let server: Awaited<ReturnType<typeof startProcess>> | null = null

  const saveStatuses: number[] = []

  try {
    await initializeWorkspace(binary, workspacePath, port)
    await createNote(binary, workspacePath, {
      file: 'conflict-note',
      graph: 'notes',
      title: 'Conflict note',
      description: 'Cursor only.',
      body: '# Conflict note\n\nFirst paragraph.\n\nSecond paragraph.\n',
    })
    server = startProcess(binary, workspacePath)
    await waitForServer(url, server)

    page.on('response', (response) => {
      if (response.request().method() === 'PUT' && response.url().includes('/api/documents/')) {
        saveStatuses.push(response.status())
      }
    })

    await page.goto(url)
    await openDocumentFromTree(page, 'notes', 'conflict-note')
    await waitForEditorReady(page)

    // Moving the caret is not an edit: no save should leave the client.
    const editor = page.locator(documentBodySelector).first()
    const paragraphs = editor.locator('.ce-paragraph')
    await paragraphs.first().click()
    for (let step = 0; step < 6; step += 1) await page.keyboard.press('ArrowDown')
    await paragraphs.last().click()
    await page.keyboard.press('End')
    await page.waitForTimeout(1_500)
    expect(saveStatuses).toEqual([])

    // One edit, flushed while its autosave may still be in flight.
    await page.keyboard.type('x')
    await page.waitForTimeout(50)
    await page.getByRole('button', { name: 'Toggle document properties' }).click()
    await page.waitForTimeout(1_500)

    expect(saveStatuses).not.toContain(409)
    await expect(page.getByText(/changed by another writer/)).toHaveCount(0)

    // Closing the properties pane flushes again; it must not conflict either.
    await page.getByRole('button', { name: 'Close document properties' }).click()
    await page.waitForTimeout(1_500)
    expect(saveStatuses).not.toContain(409)
    await expect(page.getByText(/changed by another writer/)).toHaveCount(0)

    const stored = await readDocument(url, 'notes/conflict-note')
    expect(stored.body).toContain('x')
    expect(stored.body).not.toBe('# Conflict note\n\nFirst paragraph.\n\nSecond paragraph.\n')
  } finally {
    if (server !== null) await server.stop()
    await rm(workspacePath, { recursive: true, force: true })
  }
})
