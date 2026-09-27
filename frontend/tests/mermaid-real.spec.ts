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
  runFlow,
  startProcess,
  waitForEditorReady,
  waitForServer,
  type StartedProcess,
} from './real-harness'

/**
 * Real-browser Mermaid block suite.
 *
 * Run it with `npm run test:editor:real`. The block's layout (a capped, centred
 * diagram with the source hidden behind an Edit source button), its source
 * overlay, and its enlarge-on-click dialog are pure browser behaviour, so
 * nothing short of a real browser can verify them.
 */

const BODY = `# Diagram

\`\`\`mermaid
flowchart LR
  A[Start] --> B{Decision}
  B -->|yes| C[Ship]
  B -->|no| D[Iterate]
\`\`\`
`

test.describe('Mermaid block with a real backend', () => {
  test.describe.configure({ mode: 'serial' })

  test.skip(({ browserName }) => browserName !== 'chromium', 'Validated in Chromium')

  test('caps and centres the diagram and enlarges it on click', async ({ page }) => {
    test.setTimeout(300_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-mermaid-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await runFlow(binaryPath, workspacePath, ['init'])
      await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])

      await createNote(binaryPath, workspacePath, {
        file: 'diagram-note',
        graph: 'graph1',
        title: 'Diagram Note',
        description: 'Mermaid preview geometry',
        body: BODY,
      })

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      await page.goto(url)
      await openDocumentFromTree(page, 'graph1', 'diagram-note')
      await waitForEditorReady(page)

      const block = page.locator(`${documentBodySelector} .flow-mermaid-block`).first()
      await expect(block).toBeVisible({ timeout: 20_000 })

      // The source is hidden behind the Edit source button.
      await expect(block.locator('textarea')).toHaveCount(0)
      await expect(block.locator('.flow-mermaid-block-open')).toBeVisible()

      const preview = block.locator('.flow-mermaid-block-preview')
      await expect(preview.locator('svg')).toBeVisible({ timeout: 30_000 })
      await page.waitForTimeout(400)

      const geom = await page.evaluate(() => {
        const blockEl = document.querySelector('.flow-mermaid-block')
        const previewEl = blockEl?.querySelector('.flow-mermaid-block-preview') ?? null
        const svgEl = previewEl?.querySelector('svg') ?? null
        const rect = (el: Element | null) => {
          if (el === null) return null
          const r = el.getBoundingClientRect()
          return { x: r.x, right: r.right, width: r.width }
        }
        return { block: rect(blockEl), preview: rect(previewEl), svg: rect(svgEl) }
      })

      expect(geom.block).not.toBeNull()
      expect(geom.preview).not.toBeNull()
      expect(geom.svg).not.toBeNull()
      if (geom.block === null || geom.preview === null || geom.svg === null) return

      // Capped: the diagram must not span the editor column...
      expect(geom.preview.width).toBeLessThan(geom.block.width)
      expect(geom.preview.width).toBeLessThanOrEqual(513) // 32rem
      // ...and centred inside it.
      const previewLeft = geom.preview.x - geom.block.x
      const previewRight = geom.block.right - geom.preview.right
      expect(Math.abs(previewLeft - previewRight)).toBeLessThanOrEqual(1)
      // The drawing is centred inside the capped preview.
      const svgLeft = geom.svg.x - geom.preview.x
      const svgRight = geom.preview.right - geom.svg.right
      expect(Math.abs(svgLeft - svgRight)).toBeLessThanOrEqual(1)

      // Clicking the diagram opens the shared zoom/pan dialog.
      await preview.click()
      const dialog = page.locator('.flow-diagram-lightbox').first()
      await expect(dialog).toBeVisible({ timeout: 10_000 })
      const viewport = dialog.locator('.flow-diagram-lightbox-viewport')
      await expect(viewport.locator('svg')).toBeVisible()

      // Idle pixels are stable (control); zoom and pan each change the render.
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

      // Edit source opens an overlay with a live preview.
      const inlineBefore = await preview.screenshot()
      await block.locator('.flow-mermaid-block-open').click()
      const editor = page.locator('.flow-mermaid-editor-overlay').first()
      await expect(editor).toBeVisible({ timeout: 10_000 })
      const source = editor.locator('.flow-mermaid-editor-source')
      await expect(source).toHaveValue(/flowchart LR/)
      const editorPreview = editor.locator('.flow-mermaid-editor-preview')
      await expect(editorPreview.locator('svg')).toBeVisible({ timeout: 30_000 })

      // Typing re-renders the live preview.
      await page.waitForTimeout(300)
      const editorIdle = await editorPreview.screenshot()
      await source.fill('flowchart TD; X[One] --> Y[Two]')
      await page.waitForTimeout(700)
      await expect(editorPreview.locator('svg')).toBeVisible({ timeout: 30_000 })
      expect(Buffer.compare(editorIdle, await editorPreview.screenshot())).not.toBe(0)

      await editor.locator('.flow-mermaid-editor-close').click()
      await expect(editor).toHaveCount(0)

      // Closing refreshes the inline diagram from the edited source.
      await expect(preview.locator('svg')).toBeVisible({ timeout: 30_000 })
      await page.waitForTimeout(400)
      expect(Buffer.compare(inlineBefore, await preview.screenshot())).not.toBe(0)
    } finally {
      await server?.stop()
      await rm(workspacePath, { recursive: true, force: true })
    }
  })
})
