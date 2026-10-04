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
import { TITLE_PLACEHOLDER } from '../src/components/editor/blocktools/titleField'

/**
 * Real-browser Mermaid block suite.
 *
 * Run it with `npm run test:editor:real`. The block's layout (a capped, centred
 * diagram with the source hidden behind an Edit source button), its source
 * overlay, its inline title field, and its enlarge-on-click dialog are pure
 * browser behaviour, so nothing short of a real browser can verify them.
 */

const BODY = `# Diagram

\`\`\`mermaid
flowchart LR
  A[Start] --> B{Decision}
  B -->|yes| C[Ship]
  B -->|no| D[Iterate]
\`\`\`
`

/** A source whose first line is its title, the convention the block stores. */
const TITLED_BODY = `# Titled diagram

\`\`\`mermaid
Retry budget
flowchart LR
  A[Start] --> B[Ship]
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

  test('edits the diagram title inline and renders a titled source', async ({ page }) => {
    test.setTimeout(300_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-mermaid-title-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await runFlow(binaryPath, workspacePath, ['init'])
      await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])

      await createNote(binaryPath, workspacePath, {
        file: 'untitled-note',
        graph: 'graph1',
        title: 'Untitled Note',
        description: 'Mermaid title editing',
        body: BODY,
      })
      await createNote(binaryPath, workspacePath, {
        file: 'titled-note',
        graph: 'graph1',
        title: 'Titled Note',
        description: 'Mermaid title stored in the source',
        body: TITLED_BODY,
      })

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      await page.goto(url)
      await openDocumentFromTree(page, 'graph1', 'untitled-note')
      // No `waitForEditorReady` here: it waits for a `.ce-paragraph`, and these
      // documents hold only a header and a diagram block, so that signal only
      // exists while the editor is briefly empty. The block assertions below are
      // the real readiness check for a diagram-only document.
      const block = page.locator(`${documentBodySelector} .flow-mermaid-block`).first()
      await expect(block).toBeVisible({ timeout: 20_000 })
      const titleField = block.locator('.flow-diagram-title')
      const preview = block.locator('.flow-mermaid-block-preview')

      // Untitled: the empty state is the grayed Add title placeholder, and the
      // field is an input rather than a second way to see the source.
      await expect(titleField).toHaveAttribute('placeholder', TITLE_PLACEHOLDER)
      await expect(titleField).toHaveValue('')
      await expect(preview.locator('svg')).toBeVisible({ timeout: 30_000 })

      // The button and the title share one row above the diagram.
      const row = await block.evaluate((blockEl) => {
        const rect = (selector: string) => {
          const el = blockEl.querySelector(selector)
          if (el === null) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, right: r.right, top: r.top, centerY: r.top + r.height / 2 }
        }
        return {
          button: rect('.flow-mermaid-block-open'),
          title: rect('.flow-diagram-title'),
          preview: rect('.flow-mermaid-block-preview'),
        }
      })
      expect(row.button).not.toBeNull()
      expect(row.title).not.toBeNull()
      if (row.button && row.title && row.preview) {
        expect(Math.abs(row.button.centerY - row.title.centerY)).toBeLessThanOrEqual(2)
        expect(row.title.left).toBeGreaterThanOrEqual(row.button.right)
        expect(row.preview.top).toBeGreaterThan(row.button.centerY)
      }

      // The source overlay is the read-back path: it holds the stored source,
      // title line included, and its own preview must strip that line.
      const openSourceOverlay = async () => {
        await block.locator('.flow-mermaid-block-open').click()
        const editor = page.locator('.flow-mermaid-editor-overlay').first()
        await expect(editor).toBeVisible({ timeout: 10_000 })
        return editor
      }

      await titleField.fill('Retry budget')
      await titleField.press('Enter')
      await expect(titleField).toHaveValue('Retry budget')

      let editor = await openSourceOverlay()
      await expect(editor.locator('.flow-mermaid-editor-source')).toHaveValue(/^Retry budget\nflowchart LR/)
      await expect(editor.locator('.flow-mermaid-editor-preview svg')).toBeVisible({ timeout: 30_000 })
      await expect(editor.locator('.flow-mermaid-editor-preview--error')).toHaveCount(0)
      await editor.locator('.flow-mermaid-editor-close').click()
      await expect(editor).toHaveCount(0)

      // The titled source still renders inline: it must not be fed to mermaid.
      await expect(preview.locator('svg')).toBeVisible({ timeout: 30_000 })
      await expect(preview.locator('.flow-mermaid-block-preview--error')).toHaveCount(0)

      // Clearing the title removes the line rather than storing a blank one.
      await titleField.fill('')
      await titleField.press('Enter')
      await expect(titleField).toHaveValue('')
      editor = await openSourceOverlay()
      await expect(editor.locator('.flow-mermaid-editor-source')).toHaveValue(/^flowchart LR/)
      await editor.locator('.flow-mermaid-editor-close').click()
      await expect(editor).toHaveCount(0)

      // A source that already stores a title reads back into the field and
      // renders as a diagram, which is the defect this feature fixes.
      await openDocumentFromTree(page, 'graph1', 'titled-note')
      const titledBlock = page.locator(`${documentBodySelector} .flow-mermaid-block`).first()
      await expect(titledBlock.locator('.flow-diagram-title')).toHaveValue('Retry budget', { timeout: 20_000 })
      await expect(
        titledBlock.locator('.flow-mermaid-block-preview svg'),
      ).toBeVisible({ timeout: 30_000 })
      await expect(titledBlock.locator('.flow-mermaid-block-preview--error')).toHaveCount(0)
    } finally {
      await server?.stop()
      await rm(workspacePath, { recursive: true, force: true })
    }
  })
})
