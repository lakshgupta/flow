import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, test, type Page } from '@playwright/test'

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
 * Real-browser keyboard checks.
 *
 * These two chords cannot be answered by jsdom: Ctrl/Cmd+K depends on which
 * handler sees the event first (the editor's link tool registers its shortcut
 * only once the selection toolbar opens, and the app-level command palette also
 * listens for it), and Shift+Enter depends on Editor.js leaving the key to the
 * browser. Driving a real Chromium against a real `flow service` is the only
 * way to tell those apart.
 */

const BODY = `Link this word.

- first line
- second line
`

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'

function editor(page: Page) {
  return page.locator(documentBodySelector).first()
}

/** Select `word` inside the paragraph containing `paragraphNeedle`, the way a
 *  reader does, and wait for the inline toolbar it opens. */
async function selectWord(page: Page, paragraphNeedle: string, word: string): Promise<void> {
  const point = await page.evaluate(
    ({ needle, paragraphNeedle }) => {
      const paragraphs = Array.from(
        document.querySelectorAll('[aria-label="Document body editor"] .ce-paragraph'),
      ).filter((paragraph) => paragraph.getBoundingClientRect().width > 0)
      const paragraph = paragraphs.find((candidate) => (candidate.textContent ?? '').includes(paragraphNeedle))
      if (paragraph === undefined) return null
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const text = node.textContent ?? ''
        const at = text.indexOf(needle)
        if (at < 0) continue
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + needle.length)
        const rect = range.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      }
      return null
    },
    { needle: word, paragraphNeedle },
  )
  if (point === null) throw new Error(`"${word}" is not rendered in "${paragraphNeedle}"`)
  await page.mouse.dblclick(point.x, point.y)
  await expect(
    page.locator(`${documentBodySelector} .ce-inline-toolbar [data-item-name="link"]`),
  ).toBeVisible()
}

test.describe('Keyboard behaviors with a real backend', () => {
  test.describe.configure({ mode: 'serial' })
  test.skip(({ browserName }) => browserName !== 'chromium', 'Validated in Chromium')

  test('Ctrl/Cmd+K links the selection and Shift+Enter keeps one block', async ({ page }) => {
    test.setTimeout(300_000)

    const binary = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-keyboard-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`
    let server: Awaited<ReturnType<typeof startProcess>> | null = null

    try {
      await initializeWorkspace(binary, workspacePath, port)
      const note = await createNote(binary, workspacePath, {
        file: 'keyboard-shortcuts',
        graph: 'notes',
        title: 'Keyboard Shortcuts',
        description: 'Ctrl/Cmd+K and Shift+Enter',
        body: BODY,
      })
      server = startProcess(binary, workspacePath)
      await waitForServer(url, server)

      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto(url)
      await openDocumentFromTree(page, 'notes', 'keyboard-shortcuts')
      await waitForEditorReady(page)

      const body = editor(page)
      await expect(body.locator('.flow-list-item')).toHaveCount(2)

      // Shift+Enter in a paragraph: a line break inside the same block, not a
      // new block and not a dropped key.
      const paragraph = body.locator('.ce-paragraph').first()
      await paragraph.click()
      await page.keyboard.press('End')
      await page.keyboard.press('Shift+Enter')
      await page.keyboard.type('continued')
      await expect(paragraph.locator('br')).toHaveCount(1)
      await expect(paragraph).toContainText('continued')
      await expect(body.locator('.ce-block')).toHaveCount(3)

      // Shift+Enter in a list item keeps the item intact at its depth.
      const firstItem = body.locator('.flow-list-item-text').first()
      await firstItem.click()
      await page.keyboard.press('End')
      await page.keyboard.press('Shift+Enter')
      await page.keyboard.type('wrapped')
      await expect(firstItem.locator('br')).toHaveCount(1)
      await expect(body.locator('.flow-list-item')).toHaveCount(2)
      await expect(body.locator('.flow-list-item').first()).toHaveAttribute('data-depth', '0')

      // Ctrl/Cmd+K with a text selection opens the link input. The command
      // palette owns this chord only when the editor has no selection to link.
      await selectWord(page, 'Link this word.', 'Link')
      await page.keyboard.press(`${modifier}+k`)
      const linkInput = page.locator(`${documentBodySelector} .ce-inline-toolbar input`).last()
      await expect(linkInput).toBeVisible()
      await linkInput.fill('https://example.com')
      await linkInput.press('Enter')
      await expect(body.locator('.ce-paragraph a[href="https://example.com"]')).toHaveText('Link')

      // Both behaviors reach the store: block JSON keeps the <a> and the <br>.
      await expect
        .poll(async () => {
          const stored = await readDocument(url, note.id)
          const paragraphText = String(
            (stored.blocks[0]?.data as { text?: unknown } | undefined)?.text ?? '',
          )
          const listBlock = stored.blocks.find((block) => block.type === 'list-item')
          const listContent = String(
            (listBlock?.data as { content?: unknown } | undefined)?.content ?? '',
          )
          // Editor.js may serialise the break as `<br>` or `<br />`.
          return {
            link: paragraphText.includes('<a href="https://example.com">Link</a>'),
            paragraphBreak: /<br\s*\/?>/.test(paragraphText),
            itemBreak: /<br\s*\/?>/.test(listContent),
          }
        })
        .toEqual({ link: true, paragraphBreak: true, itemBreak: true })
    } finally {
      if (server !== null) await server.stop()
      await rm(workspacePath, { recursive: true, force: true })
    }
  })
})
