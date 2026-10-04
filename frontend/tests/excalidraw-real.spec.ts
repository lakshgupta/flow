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
import { TITLE_PLACEHOLDER } from '../src/components/editor/blocktools/titleField'

/**
 * Real-browser Excalidraw block suite.
 *
 * Run it with `npm run test:editor:real`. The block edits its scene in a React
 * root mounted outside Editor.js, so nothing short of a real browser can tell a
 * working canvas from an overlay that opens onto an empty host: the mount
 * failure this covers was silent (the dynamic import chain caught and dropped
 * the error) and only visible as a blank `.flow-excalidraw-canvas-host`.
 *
 * The title assertions here also need a real canvas: the title lives inside the
 * scene envelope, and only the canvas's own `onChange` can prove it survives
 * the envelope being rewritten.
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
      // The title has its own field now, so the summary carries only the count.
      await expect(block.locator('.flow-excalidraw-block-summary')).toHaveText('1 element')
      const titleField = block.locator('.flow-diagram-title')
      await expect(titleField).toHaveValue('My sketch')
      await expect(titleField).toHaveAttribute('placeholder', TITLE_PLACEHOLDER)

      // The drawing shows inline as an SVG thumbnail, without opening anything.
      // This has to come before any geometry is read: while the thumbnail is
      // still ``:empty`` the preview is `display: none` and measures as 0.
      const preview = block.locator('.flow-excalidraw-block-preview')
      await expect(preview.locator('svg')).toBeVisible({ timeout: 30_000 })

      // The button and the title share one row above the drawing.
      const row = await block.evaluate((blockEl) => {
        const rect = (selector: string) => {
          const el = blockEl.querySelector(selector)
          if (el === null) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, right: r.right, top: r.top, centerY: r.top + r.height / 2 }
        }
        return {
          button: rect('.flow-excalidraw-block-open'),
          title: rect('.flow-diagram-title'),
          preview: rect('.flow-excalidraw-block-preview'),
        }
      })
      expect(row.button).not.toBeNull()
      expect(row.title).not.toBeNull()
      if (row.button && row.title && row.preview) {
        expect(Math.abs(row.button.centerY - row.title.centerY)).toBeLessThanOrEqual(2)
        expect(row.title.left).toBeGreaterThanOrEqual(row.button.right)
        expect(row.preview.top).toBeGreaterThan(row.button.centerY)
      }

      // Clicking the thumbnail enlarges it into a dialog whose zoom and pan are
      // scoped to that dialog.
      await preview.click()
      const dialog = page.locator('.flow-diagram-lightbox').first()
      await expect(dialog).toBeVisible({ timeout: 10_000 })
      const viewport = dialog.locator('.flow-diagram-lightbox-viewport')
      await expect(viewport.locator('svg')).toBeVisible()

      // Prove the zoom/pan actually apply: the idle dialog is pixel-stable (the
      // control), a Zoom in click changes the render, and a drag pans it again.
      await page.waitForTimeout(400)
      const idle = await viewport.screenshot()
      expect(Buffer.compare(idle, await viewport.screenshot())).toBe(0)
      await dialog.locator('.flow-diagram-lightbox-button', { hasText: 'Zoom in' }).click()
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
      await dialog.locator('.flow-diagram-lightbox-button', { hasText: 'Close' }).click()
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

      // A title set here lives in the envelope, so it must survive the canvas
      // rewriting that envelope — the block used to drop flowTitle on change.
      await titleField.fill('Renamed sketch')
      await titleField.press('Enter')
      await expect(titleField).toHaveValue('Renamed sketch')

      // Re-opening after a close must mount a fresh root.
      await block.locator('.flow-excalidraw-block-open').click()
      const reopened = page.locator('.flow-excalidraw-overlay').first()
      const canvasHost = reopened.locator('.flow-excalidraw-canvas-host')
      await expect(canvasHost.locator('.excalidraw').first()).toBeVisible({ timeout: 60_000 })

      // Draw a rectangle: without a real scene change the canvas would never
      // rebuild the envelope, and the survival assertion would pass trivially.
      // The tool is picked by shortcut (the toolbar's tool inputs are
      // `pointer-events: none` radios) and the drag avoids the floating toolbar
      // that sits over the left of the host.
      const canvasBox = await canvasHost.boundingBox()
      expect(canvasBox).not.toBeNull()
      if (canvasBox) {
        await page.mouse.click(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2)
        await page.keyboard.press('r')
        await page.mouse.move(canvasBox.x + 520, canvasBox.y + 300)
        await page.mouse.down()
        await page.mouse.move(canvasBox.x + 660, canvasBox.y + 400, { steps: 10 })
        await page.mouse.up()
        await page.waitForTimeout(800)
      }

      await reopened.locator('.flow-excalidraw-close').click()
      await expect(reopened).toHaveCount(0, { timeout: 15_000 })

      // The field is re-mounted on close, so both the surviving title and the
      // new element count come from the envelope the canvas wrote.
      await expect(block.locator('.flow-diagram-title')).toHaveValue('Renamed sketch')
      await expect(block.locator('.flow-excalidraw-block-summary')).toHaveText('2 elements')
    } finally {
      await server?.stop()
      await rm(workspacePath, { recursive: true, force: true })
    }
  })
})
