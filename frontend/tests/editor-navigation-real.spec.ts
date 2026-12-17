import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, test } from '@playwright/test'

import {
  appendParagraph,
  createNote,
  documentBodySelector,
  editorParagraphTexts,
  enableGraphCanvas,
  ensureFlowBinary,
  getFreePort,
  openDocumentFromTree,
  openGraphFromTree,
  paragraphTexts,
  readDocument,
  readDocumentOrNull,
  runFlow,
  startProcess,
  waitForServer,
  type DocumentResponse,
  type FlowBlock,
  type StartedProcess,
} from './real-harness'

/**
 * Real-browser editor and graph-canvas regression suite.
 *
 * Run it with `npm run test:editor:real` (Chromium only; the suite skips the
 * other browser projects). The CLI, the throwaway workspace, and the served UI
 * come from `real-harness.ts`, shared with the other real suites — unlike the
 * older Vite-dev-server specs it needs no separately started dev server.
 */

test.describe('Graph editor navigation with real backend', () => {
  test.describe.configure({ mode: 'serial' })

  // Chromium only. Skipping at collection time (rather than inside each test)
  // keeps the other projects from launching a browser they never use.
  test.skip(({ browserName }) => browserName !== 'chromium', 'Validated in Chromium')

  test('keeps horizontal canvas layout active instead of auto-resetting', async ({ page }) => {
    test.setTimeout(180_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-workspace-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await runFlow(binaryPath, workspacePath, ['init'])
      await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])

      const layoutNote1 = await createNote(binaryPath, workspacePath, {
        file: 'layout-note-1',
        graph: 'graph1',
        title: 'Layout Note 1',
        description: 'Layout test note 1',
        body: 'Alpha\n',
      })
      const layoutNote2 = await createNote(binaryPath, workspacePath, {
        file: 'layout-note-2',
        graph: 'graph1',
        title: 'Layout Note 2',
        description: 'Layout test note 2',
        body: 'Beta\n',
      })
      const layoutNote3 = await createNote(binaryPath, workspacePath, {
        file: 'layout-note-3',
        graph: 'graph1',
        title: 'Layout Note 3',
        description: 'Layout test note 3',
        body: 'Gamma\n',
      })

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)
      await enableGraphCanvas(url, 'graph1')

      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.goto(url)

      await openGraphFromTree(page, 'graph1')
      await expect(page.locator(`.graph-canvas-overlay-node[data-nodeid="${layoutNote1.id}"]`)).toBeVisible()
      await expect(page.locator(`.graph-canvas-overlay-node[data-nodeid="${layoutNote2.id}"]`)).toBeVisible()
      await expect(page.locator(`.graph-canvas-overlay-node[data-nodeid="${layoutNote3.id}"]`)).toBeVisible()

      await page.getByRole('button', { name: 'Switch to horizontal layout' }).click()
      const activeHorizontalButton = page.getByRole('button', { name: 'Switch to user-adjusted layout' })
      await expect(activeHorizontalButton).toHaveAttribute('aria-pressed', 'true')

      // Trigger a canvas data refresh path while horizontal mode is active.
      const firstDescription = page
        .locator(`.graph-canvas-overlay-node[data-nodeid="${layoutNote1.id}"] .graph-canvas-node-description-input`)
      await firstDescription.fill('layout refresh probe')
      await firstDescription.blur()
      await expect(activeHorizontalButton).toHaveAttribute('aria-pressed', 'true')

      await page.waitForTimeout(5_000)
      await expect(activeHorizontalButton).toHaveAttribute('aria-pressed', 'true')

      // The canvas edit reached the store, so the refresh path above saved real
      // content rather than only re-rendering.
      await expect.poll(async () => (await readDocument(url, layoutNote1.id)).description)
        .toBe('layout refresh probe')
    } finally {
      if (server !== null) {
        await server.stop()
      }

      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  test('supports ctrl/cmd multi-select merge and preserves graph links', async ({ page }) => {
    test.setTimeout(180_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-workspace-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await runFlow(binaryPath, workspacePath, ['init'])
      await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])

      const mergeTarget = await createNote(binaryPath, workspacePath, {
        file: 'merge-target',
        graph: 'graph1',
        title: 'Merge Target',
        description: 'Target note',
        body: 'Target body\n',
      })
      const mergeIncoming = await createNote(binaryPath, workspacePath, {
        file: 'merge-incoming',
        graph: 'graph1',
        title: 'Merge Incoming',
        description: 'Incoming note',
        body: 'Incoming body\n',
      })
      const mergeOther = await createNote(binaryPath, workspacePath, {
        file: 'merge-other',
        graph: 'graph1',
        title: 'Merge Other',
        description: 'Secondary merge note',
        body: 'Other body\n',
      })
      const mergeOutsideA = await createNote(binaryPath, workspacePath, {
        file: 'merge-outside-a',
        graph: 'graph1',
        title: 'Outside A',
        description: 'Outside target A',
        body: 'Outside A\n',
      })
      const mergeOutsideB = await createNote(binaryPath, workspacePath, {
        file: 'merge-outside-b',
        graph: 'graph1',
        title: 'Outside B',
        description: 'Outside target B',
        body: 'Outside B\n',
      })

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      const linkSeedPayloads = [
        { fromId: mergeTarget.id, toId: mergeOutsideA.id, context: 'target edge' },
        { fromId: mergeOther.id, toId: mergeOutsideB.id, context: 'other edge' },
        { fromId: mergeIncoming.id, toId: mergeOther.id, context: 'incoming edge' },
      ]
      for (const payload of linkSeedPayloads) {
        const response = await fetch(`${url}/api/links`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        expect(response.ok).toBeTruthy()
      }

      // The merged-away document's links move to the target, so the target must
      // start with the links it already had.
      expect((await readDocument(url, mergeTarget.id)).links?.map((link) => link.node)).toEqual([mergeOutsideA.id])

      await enableGraphCanvas(url, 'graph1')

      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.goto(url)

      await openGraphFromTree(page, 'graph1')
      await expect(page.locator(`.graph-canvas-overlay-node[data-nodeid="${mergeTarget.id}"]`)).toBeVisible()
      await expect(page.locator(`.graph-canvas-overlay-node[data-nodeid="${mergeOther.id}"]`)).toBeVisible()

      const modifierKey = process.platform === 'darwin' ? 'Meta' : 'Control'
      await page.keyboard.down(modifierKey)
      await page.locator(`.graph-canvas-overlay-node[data-nodeid="${mergeTarget.id}"]`).click()
      await page.locator(`.graph-canvas-overlay-node[data-nodeid="${mergeOther.id}"]`).click()
      await page.keyboard.up(modifierKey)

      await expect(
        page.locator(`.graph-canvas-overlay-node[data-nodeid="${mergeTarget.id}"] .canvas-selection-badge`),
      ).toHaveText('1')
      await expect(
        page.locator(`.graph-canvas-overlay-node[data-nodeid="${mergeOther.id}"] .canvas-selection-badge`),
      ).toHaveText('2')
      await expect(page.getByRole('button', { name: 'Merge', exact: true })).toBeVisible()

      const mergeResponsePromise = page.waitForResponse((response) => {
        return response.url().endsWith('/api/documents/merge') && response.request().method() === 'POST'
      })
      await page.getByRole('button', { name: 'Merge', exact: true }).click()
      const mergeResponse = await mergeResponsePromise
      expect(mergeResponse.ok()).toBeTruthy()

      // Store assertions replacing the old Markdown-file reads: the merged-away
      // document is gone, its links now live on the target, and referencers were
      // repointed at the target.
      await expect.poll(async () => (await readDocumentOrNull(url, mergeOther.id)) === null).toBe(true)
      await expect.poll(async () => {
        const target = await readDocument(url, mergeTarget.id)
        return (target.links ?? []).map((link) => link.node).sort()
      }).toEqual([mergeOutsideA.id, mergeOutsideB.id].sort())
      await expect.poll(async () => {
        const incoming = await readDocument(url, mergeIncoming.id)
        return (incoming.links ?? []).map((link) => link.node)
      }).toEqual([mergeTarget.id])
    } finally {
      if (server !== null) {
        await server.stop()
      }

      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  test('persists a new paragraph when switching documents', async ({ page }) => {
    test.setTimeout(180_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-workspace-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await runFlow(binaryPath, workspacePath, ['init'])
      await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])

      const overviewNote = await createNote(binaryPath, workspacePath, {
        file: 'overview',
        graph: 'execution',
        title: 'Overview',
        description: 'Execution overview',
        body: 'Overview body\n',
      })

      const followUpNote = await createNote(binaryPath, workspacePath, {
        file: 'follow-up',
        graph: 'execution',
        title: 'Follow Up',
        description: 'Execution follow-up',
        body: 'Follow up body\n',
      })

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.goto(url)

      await openDocumentFromTree(page, 'execution', 'overview')
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Overview')
      await expect(page.locator(documentBodySelector).first()).toBeVisible()
      expect(await editorParagraphTexts(page)).toEqual(['Overview body'])

      await appendParagraph(page, 'Second paragraph')

      // Switching documents is a teardown path: the pending edit has to be
      // flushed before the other document replaces it in the editor.
      await openDocumentFromTree(page, 'execution', 'follow-up')
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Follow Up')

      await expect.poll(async () => paragraphTexts((await readDocument(url, overviewNote.id)).blocks))
        .toEqual(['Overview body', 'Second paragraph'])

      // Switching back renders straight from the store.
      await openDocumentFromTree(page, 'execution', 'overview')
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Overview')
      await expect.poll(async () => editorParagraphTexts(page)).toEqual(['Overview body', 'Second paragraph'])

      // The other document was not touched by the switch.
      expect(paragraphTexts((await readDocument(url, followUpNote.id)).blocks)).toEqual(['Follow up body'])
    } finally {
      if (server !== null) {
        await server.stop()
      }

      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  test('persists multiple paragraphs when switching documents', async ({ page }) => {
    test.setTimeout(180_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-workspace-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await runFlow(binaryPath, workspacePath, ['init'])
      await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])

      const overviewNote = await createNote(binaryPath, workspacePath, {
        file: 'overview',
        graph: 'execution',
        title: 'Overview',
        description: 'Execution overview',
        body: 'Overview body\n',
      })

      await createNote(binaryPath, workspacePath, {
        file: 'follow-up',
        graph: 'execution',
        title: 'Follow Up',
        description: 'Execution follow-up',
        body: 'Follow up body\n',
      })

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.goto(url)

      await openDocumentFromTree(page, 'execution', 'overview')
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Overview')

      await appendParagraph(page, 'Second paragraph')
      await appendParagraph(page, 'Third paragraph')

      await openDocumentFromTree(page, 'execution', 'follow-up')
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Follow Up')

      await expect.poll(async () => paragraphTexts((await readDocument(url, overviewNote.id)).blocks))
        .toEqual(['Overview body', 'Second paragraph', 'Third paragraph'])

      await openDocumentFromTree(page, 'execution', 'overview')
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Overview')
      await expect.poll(async () => editorParagraphTexts(page))
        .toEqual(['Overview body', 'Second paragraph', 'Third paragraph'])
    } finally {
      if (server !== null) {
        await server.stop()
      }

      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  test('renders and persists attachment, PDF, and command blocks', async ({ page }) => {
    test.setTimeout(180_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-workspace-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await runFlow(binaryPath, workspacePath, ['init'])
      await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])

      // A command node with a real Taskfile: the embedded go-task engine runs
      // `cmds` itself, so this needs no binary on PATH.
      const commandBody = [
        '```yaml',
        "version: '3'",
        '',
        'tasks:',
        '  default:',
        '    cmds:',
        '      - echo hello-from-command-block',
        '```',
      ].join('\n')
      await runFlow(binaryPath, workspacePath, [
        'create',
        'command',
        '--file',
        'e2e-command',
        '--graph',
        'execution',
        '--title',
        'E2E Command',
        '--name',
        'e2e-command',
        '--run',
        'echo legacy-run',
        '--body',
        commandBody,
      ])

      // The note ships as Markdown only: on first open the editor parses it
      // (the read-once path), which is exactly the promotion under test — a
      // link or a fence becoming a real block.
      const note = await createNote(binaryPath, workspacePath, {
        file: 'embeds',
        graph: 'execution',
        title: 'Embeds',
        description: 'Embed blocks',
        body: [
          '# Embed blocks',
          '',
          '[Design spec](/api/files?path=data%2Fcontent%2Fexecution%2Fspec.pdf)',
          '',
          '[Raw data](/api/files?path=data%2Fcontent%2Fexecution%2Fdata.csv)',
          '',
          '```flow-command',
          'execution/e2e-command',
          '```',
          '',
          'Trailing paragraph.',
          '',
        ].join('\n'),
      })

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.goto(url)

      await openDocumentFromTree(page, 'execution', 'embeds')
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Embeds')

      // A PDF link becomes the reader block, not a bare anchor.
      const pdfBlock = page.locator(`${documentBodySelector} .flow-pdf-block`).first()
      await expect(pdfBlock).toBeVisible()
      await expect(pdfBlock.locator('.flow-pdf-block-name')).toHaveText('Design spec')

      // The reader is lazy: it only exists while expanded, and it never hands
      // the file to the browser's PDF plugin.
      await expect(pdfBlock.locator('.flow-pdf-reader')).toHaveCount(0)
      await pdfBlock.getByRole('button', { name: 'Read here' }).click()
      await expect(pdfBlock.locator('.flow-pdf-reader')).toHaveCount(1)
      await expect(pdfBlock.locator('embed')).toHaveCount(0)

      // Any other asset link becomes an attachment card.
      const attachment = page.locator(`${documentBodySelector} .cdx-attaches`).first()
      await expect(attachment).toBeVisible()
      await expect(attachment.locator('.cdx-attaches__title')).toHaveText('Raw data')

      // The `flow-command` fence becomes a runnable block.
      const commandBlock = page.locator(`${documentBodySelector} .flow-command-block`).first()
      await expect(commandBlock).toBeVisible()
      await expect(commandBlock.locator('.flow-command-block-target')).toHaveText('execution/e2e-command')
      await expect(commandBlock.locator('.flow-command-block-task-name')).toHaveText('default')

      await commandBlock.locator('.flow-command-block-run').click()
      await expect(commandBlock.locator('.flow-command-block-output')).toContainText(
        'hello-from-command-block',
        { timeout: 30_000 },
      )

      // Editing the note promotes the parsed Markdown to canonical block JSON,
      // so the store must now hold the three embed types plus the paragraphs —
      // not the link text they were parsed from.
      await appendParagraph(page, 'After the embeds')
      await openDocumentFromTree(page, 'execution', 'e2e-command')
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('E2E Command')

      await expect.poll(async () => (await readDocument(url, note.id)).blocks.map((block) => block.type))
        .toEqual(['header', 'pdf', 'attachment', 'command', 'paragraph', 'paragraph'])

      const persisted = (await readDocument(url, note.id)).blocks
      expect(persisted[1]?.data).toMatchObject({ url: expect.stringContaining('spec.pdf'), name: 'Design spec' })
      expect(persisted[3]?.data).toMatchObject({ documentId: 'execution/e2e-command' })
    } finally {
      if (server !== null) {
        await server.stop()
      }

      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  test('scrolls the editor to the section a sidebar table-of-contents item names', async ({ page }) => {
    test.setTimeout(180_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-toc-nav-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await runFlow(binaryPath, workspacePath, ['init'])
      await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])

      const filler = Array.from(
        { length: 40 },
        (_, index) => `Paragraph ${index + 1} with enough text to fill a line and push the next heading far below the fold.`,
      ).join('\n\n')
      await createNote(binaryPath, workspacePath, {
        file: 'toc-navigation',
        graph: 'graph1',
        title: 'TOC Navigation',
        description: 'Table-of-contents navigation probe',
        body: `# Getting Started\n\n${filler}\n\n## Deep Section\n\nFinal paragraph.\n`,
      })

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      await page.setViewportSize({ width: 1400, height: 800 })
      await page.goto(url)
      await openDocumentFromTree(page, 'graph1', 'toc-navigation')

      // Opening a document swaps the left sidebar to its table of contents.
      const toc = page.getByTestId('sidebar-toc-view')
      await expect(toc).toBeVisible({ timeout: 20_000 })

      const wrapper = page.locator('.codex-editor-wrapper').first()
      const deepHeading = page.locator('.codex-editor-wrapper h2', { hasText: 'Deep Section' }).first()
      await expect(deepHeading).toBeAttached({ timeout: 20_000 })
      // The heading starts below the fold. TOC ids are lowercase slugs
      // (`deep-section`), so a click must resolve them against the rendered
      // heading's case-preserving text and scroll that heading into view.
      await expect(deepHeading).not.toBeInViewport()

      await toc.getByRole('button', { name: 'Deep Section', exact: true }).click()

      await expect(deepHeading).toBeInViewport({ ratio: 0.9, timeout: 10_000 })
      await expect.poll(() => wrapper.evaluate((element) => element.scrollTop), { timeout: 10_000 }).toBeGreaterThan(0)
    } finally {
      if (server !== null) {
        await server.stop()
      }

      await rm(workspacePath, { recursive: true, force: true })
    }
  })
})
