import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, test } from '@playwright/test'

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
  type StartedProcess,
} from './real-harness'

/**
 * Real-browser Excalidraw block suite.
 *
 * Run it with `npm run test:editor:real`. The block edits its scene in a React
 * root mounted outside Editor.js, so nothing short of a real browser can tell a
 * working canvas from an overlay that opens onto an empty host: the mount
 * failure this covers was silent (the dynamic import chain caught and dropped
 * the error) and only visible as a blank `.flow-excalidraw-canvas-host`.
 */

/** A minimal, valid Excalidraw scene holding one rectangle. */
const SCENE = JSON.stringify({
  type: 'excalidraw',
  version: 2,
  source: 'flow',
  elements: [
    {
      id: 'rect1',
      type: 'rectangle',
      x: 100,
      y: 100,
      width: 150,
      height: 80,
      angle: 0,
      strokeColor: '#1e1e1e',
      backgroundColor: 'transparent',
      fillStyle: 'hachure',
      strokeWidth: 2,
      strokeStyle: 'solid',
      roughness: 1,
      opacity: 100,
      groupIds: [],
      frameId: null,
      roundness: { type: 3 },
      seed: 1,
      version: 1,
      versionNonce: 1,
      isDeleted: false,
      boundElements: null,
      updated: 1,
      link: null,
      locked: false,
    },
  ],
  appState: { viewBackgroundColor: '#ffffff' },
  files: {},
  flowTitle: 'My sketch',
})

test.describe('Excalidraw block with a real backend', () => {
  test.describe.configure({ mode: 'serial' })

  test.skip(({ browserName }) => browserName !== 'chromium', 'Validated in Chromium')

  test('renders the summary and opens a live canvas', async ({ page }) => {
    test.setTimeout(300_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-excalidraw-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await runFlow(binaryPath, workspacePath, ['init'])
      await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])

      const note = await createNote(binaryPath, workspacePath, {
        file: 'draw-note',
        graph: 'graph1',
        title: 'Draw Note',
        description: 'Excalidraw block regression',
        body: `# Drawing\n\n\`\`\`excalidraw\n${SCENE}\n\`\`\`\n`,
      })

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      // The stored document must carry a first-class excalidraw block, not a
      // plain code block still holding the fenced text.
      const stored = await readDocument(url, note.id)
      expect(stored.blocks.map((block) => block.type)).toEqual(['header', 'excalidraw'])

      await page.goto(url)
      await openDocumentFromTree(page, 'graph1', 'draw-note')
      await waitForEditorReady(page)

      const block = page.locator(`${documentBodySelector} .flow-excalidraw-block`).first()
      await expect(block).toBeVisible({ timeout: 20_000 })
      await expect(block.locator('.flow-excalidraw-block-summary')).toHaveText('Drawing: My sketch (1 element)')

      // The drawing shows inline as an SVG thumbnail, without opening anything.
      const preview = block.locator('.flow-excalidraw-block-preview')
      await expect(preview.locator('svg')).toBeVisible({ timeout: 30_000 })

      // Clicking the thumbnail enlarges it into a dialog whose zoom and pan are
      // scoped to that dialog.
      await preview.click()
      const dialog = page.locator('.flow-excalidraw-lightbox').first()
      await expect(dialog).toBeVisible({ timeout: 10_000 })
      const viewport = dialog.locator('.flow-excalidraw-lightbox-viewport')
      await expect(viewport.locator('svg')).toBeVisible()

      // Prove the zoom/pan actually apply: the idle dialog is pixel-stable (the
      // control), a Zoom in click changes the render, and a drag pans it again.
      await page.waitForTimeout(400)
      const idle = await viewport.screenshot()
      expect(Buffer.compare(idle, await viewport.screenshot())).toBe(0)
      await dialog.locator('.flow-excalidraw-lightbox-button', { hasText: 'Zoom in' }).click()
      await page.waitForTimeout(300)
      const zoomed = await viewport.screenshot()
      expect(Buffer.compare(idle, zoomed)).not.toBe(0)
      const viewportBox = await viewport.boundingBox()
      expect(viewportBox).not.toBeNull()
      if (viewportBox) {
        await page.mouse.move(viewportBox.x + viewportBox.width / 2, viewportBox.y + viewportBox.height / 2)
        await page.mouse.down()
        await page.mouse.move(viewportBox.x + viewportBox.width / 2 + 80, viewportBox.y + viewportBox.height / 2 + 40, { steps: 8 })
        await page.mouse.up()
        await page.waitForTimeout(300)
        expect(Buffer.compare(zoomed, await viewport.screenshot())).not.toBe(0)
      }
      await dialog.locator('.flow-excalidraw-lightbox-button', { hasText: 'Close' }).click()
      await expect(dialog).toHaveCount(0)

      await block.locator('.flow-excalidraw-block-open').click()

      const overlay = page.locator('.flow-excalidraw-overlay').first()
      await expect(overlay).toBeVisible({ timeout: 10_000 })

      // The canvas is the whole point of the block: an overlay over an empty
      // host means the React root was torn down before its render committed.
      const canvas = overlay.locator('.flow-excalidraw-canvas-host .excalidraw').first()
      await expect(canvas).toBeVisible({ timeout: 60_000 })
      await expect(canvas.locator('canvas').first()).toBeVisible()

      // Closing unmounts the canvas and removes the overlay; a stale root would
      // leave either the panel or the React root behind.
      await overlay.locator('.flow-excalidraw-close').click()
      await expect(overlay).toHaveCount(0, { timeout: 15_000 })

      // Closing re-renders the inline thumbnail from the edited scene.
      await expect(block.locator('.flow-excalidraw-block-preview svg')).toBeVisible({ timeout: 30_000 })

      // Re-opening after a close must mount a fresh root.
      await block.locator('.flow-excalidraw-block-open').click()
      const reopened = page.locator('.flow-excalidraw-overlay').first()
      await expect(reopened.locator('.flow-excalidraw-canvas-host .excalidraw').first()).toBeVisible({ timeout: 60_000 })
      await reopened.locator('.flow-excalidraw-close').click()
      await expect(reopened).toHaveCount(0, { timeout: 15_000 })
    } finally {
      await server?.stop()
      await rm(workspacePath, { recursive: true, force: true })
    }
  })
})
