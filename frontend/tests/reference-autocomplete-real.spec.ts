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
} from './real-harness'

test.describe('inline node references', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'chromium')

  test('typing `[[` searches nodes, stores a stable reference, and opens its target', async ({ page }) => {
    test.setTimeout(300_000)
    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-reference-autocomplete-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    await runFlow(binaryPath, workspacePath, ['init'])
    await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])
    const source = await createNote(binaryPath, workspacePath, {
      file: 'reference-source',
      title: 'Reference source',
      body: 'A source paragraph.',
      graph: 'references',
      description: 'Reference autocomplete source',
    })
    const target = await createNote(binaryPath, workspacePath, {
      file: 'target-node',
      title: 'Target node',
      body: 'Target body.',
      graph: 'references',
      description: 'Reference autocomplete target',
    })

    const server = startProcess(binaryPath, workspacePath)
    await waitForServer(url, server)
    try {
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.goto(url)
      await openDocumentFromTree(page, 'references', 'reference-source')
      await waitForEditorReady(page)

      const paragraph = page.locator(`${documentBodySelector} .ce-paragraph`).filter({ hasText: 'A source paragraph.' })
      await paragraph.click()
      await page.keyboard.press('End')
      await page.keyboard.type(' [[Target')

      const option = page.getByRole('option', { name: 'Target node' })
      await expect(option).toBeVisible({ timeout: 10_000 })
      await option.click()

      const reference = page.locator(`${documentBodySelector} a[href*="#flow-reference?"]`)
      await expect(reference).toHaveText('Target node')
      await expect(reference).toHaveAttribute('href', /target=references%2Ftarget-node/)

      await expect.poll(async () => {
        const response = await readDocument(url, source.id)
        const text = response.blocks
          .filter((block) => block.type === 'paragraph')
          .map((block) => String(block.data?.text ?? ''))
          .join('\n')
        return { text, inlineReferences: (response as typeof response & { inlineReferences?: Array<{ targetId: string }> }).inlineReferences }
      }, { timeout: 20_000 }).toEqual({
        text: 'A source paragraph. [[references/target-node]]',
        inlineReferences: [{
          targetId: target.id,
          token: `[[${target.id}]]`,
          raw: target.id,
          targetType: 'note',
          targetGraph: 'references',
          targetTitle: 'Target node',
          targetPath: expect.any(String),
          targetBreadcrumb: expect.any(String),
        }],
      })

      await reference.click()
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Target node')
    } finally {
      await server.stop()
      await rm(workspacePath, { recursive: true, force: true })
    }
  })
})
