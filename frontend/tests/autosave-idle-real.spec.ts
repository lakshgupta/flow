import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, test } from '@playwright/test'

import {
  createNote,
  enableGraphCanvas,
  ensureFlowBinary,
  getFreePort,
  openGraphFromTree,
  runFlow,
  startProcess,
  waitForServer,
  type StartedProcess,
} from './real-harness'

/**
 * Opening a document must not write it. The editor mints durable block ids for
 * pinning on first render; those ids are saved lazily (on the first edit or a
 * pin), not as an open-time autosave.
 */
test.describe('right-pane autosave', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Validated in Chromium')

  test('does not autosave an untouched node opened in the right pane', async ({ page }) => {
    test.setTimeout(180_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-idle-save-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`
    let server: StartedProcess | null = null

    try {
      await runFlow(binaryPath, workspacePath, ['init'])
      await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])
      const note = await createNote(binaryPath, workspacePath, {
        file: 'idle-note',
        graph: 'idle',
        title: 'Idle note',
        description: 'Idle test',
        body: '# Heading\n\n- alpha\n- beta\n',
      })

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)
      await enableGraphCanvas(url, 'idle')

      const saves: string[] = []
      page.on('request', (request) => {
        if (request.method() === 'PUT' && request.url().includes('/api/documents/')) {
          saves.push(request.url())
        }
      })

      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.goto(url)
      await openGraphFromTree(page, 'idle')

      const node = page.locator(`.graph-canvas-overlay-node[data-nodeid="${note.id}"]`)
      await expect(node).toBeVisible({ timeout: 20_000 })
      await node.dblclick()
      await expect(page.getByLabel('Graph node document panel')).toBeVisible()
      await page.waitForTimeout(4_000)

      expect(saves).toEqual([])
    } finally {
      await server?.stop()
      await rm(workspacePath, { recursive: true, force: true })
    }
  })
})
