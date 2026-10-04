import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import {
  createNote,
  documentBodySelector,
  ensureFlowBinary,
  getFreePort,
  openDocumentFromTree,
  paragraphTexts,
  readDocument,
  runFlow,
  startProcess,
  waitForEditorReady,
  waitForServer,
  type CreatedNote,
} from './real-harness'

/**
 * Real-browser selection-toolbar suite for the inline formatting batch.
 *
 * Only a browser can answer the questions that matter here: whether the inline
 * toolbar actually opens for a selection, whether the highlight / colour tools
 * land in the DOM Editor.js renders (the static `sanitize` configs are what
 * decide that), and whether the block-style control converts through Editor.js's
 * own conversion config. The unit tests cover each tool's logic against jsdom;
 * this spec covers the Editor.js integration they cannot.
 *
 * The interaction is deliberately user-shaped: a double-click selects a word (a
 * real selection, the way the toolbar's `selectionchange` listener sees one),
 * and the toolbar item / menu entry is clicked. That matters because Editor.js
 * hands every tool the *live* selection when the toolbar item is activated, and
 * because the tools re-read the current block when the toolbar opens.
 */

const BODY = `Highlight this word.

Colour this word.
`

const TURN_INTO_BODY = `Turn this into a heading.
`

const TOOLBAR_BODY = `Paragraph with a word here.

## Heading with a word here.

- list with a word here
`

const BLOCK_STYLE_BODY = `Style this paragraph.
`

/** The inline toolbar of the document editor, not of any other surface. */
function inlineToolbar(page: Page) {
  return page.locator(`${documentBodySelector} .ce-inline-toolbar`)
}

function editor(page: Page) {
  return page.locator(documentBodySelector).first()
}

/**
 * Start a workspace with one note and open it, ready for a toolbar
 * interaction. Returns the note and a cleanup that stops the server and removes
 * the workspace.
 */
async function startWorkspace(
  page: Page,
  note: { file: string; title: string; body: string },
): Promise<{ url: string; note: CreatedNote; cleanup: () => Promise<void> }> {
  const binaryPath = await ensureFlowBinary()
  const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-inline-'))
  const port = await getFreePort()
  const url = `http://127.0.0.1:${port}`

  await runFlow(binaryPath, workspacePath, ['init'])
  await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])
  const created = await createNote(binaryPath, workspacePath, {
    ...note,
    graph: 'graph1',
    description: 'Selection toolbar',
  })

  const server = startProcess(binaryPath, workspacePath)
  await waitForServer(url, server)

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(url)
  await openDocumentFromTree(page, 'graph1', note.file)
  await waitForEditorReady(page)

  return {
    url,
    note: created,
    cleanup: async () => {
      await server.stop()
      await rm(workspacePath, { recursive: true, force: true })
    },
  }
}

/**
 * The on-screen middle of `word` in the visible paragraph containing
 * `paragraphText`, or null while that paragraph is not rendered yet.
 *
 * The paragraph is located by its text rather than by index: Editor.js renders
 * an initial empty block before the document's own blocks arrive, so a fixed
 * index would point at the wrong paragraph on a slower run.
 */
async function findWordPoint(
  page: Page,
  paragraphText: string,
  word: string,
  blockSelector = '.ce-paragraph',
): Promise<{ x: number; y: number } | null> {
  return await page.evaluate(
    ({ selector, paragraphNeedle, needle }) => {
      const paragraphs = Array.from(document.querySelectorAll(selector)).filter(
        (paragraph) => paragraph.getBoundingClientRect().width > 0,
      )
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
    { selector: `${documentBodySelector} ${blockSelector}`, paragraphNeedle: paragraphText, needle: word },
  )
}

/**
 * Select a word the way a reader does: double-click it, then wait for the
 * toolbar. The toolbar *container* is a zero-height absolute host (its items are
 * positioned inside it), so the wait targets the highlight item, which has a
 * real box.
 */
async function selectWord(
  page: Page,
  paragraphText: string,
  word: string,
  blockSelector?: string,
): Promise<void> {
  let point: { x: number; y: number } | null = null
  for (let attempt = 0; point === null && attempt < 20; attempt += 1) {
    point = await findWordPoint(page, paragraphText, word, blockSelector)
    if (point === null) await page.waitForTimeout(250)
  }
  if (point === null) {
    throw new Error(`"${word}" is not rendered in the paragraph containing "${paragraphText}"`)
  }

  await page.mouse.dblclick(point.x, point.y)
  await expect(inlineToolbar(page).locator('[data-item-name="highlight"]')).toBeVisible()
}

/** Activate a selection-toolbar item by the tool name Editor.js gives it. */
async function activateTool(page: Page, name: string): Promise<void> {
  await inlineToolbar(page).locator(`[data-item-name="${name}"]`).click()
}

/** A selection-toolbar item (the popover item Editor.js wraps each tool in). */
function toolbarItem(page: Page, name: string) {
  return inlineToolbar(page).locator(`[data-item-name="${name}"]`)
}

/** The text-style tool's own button (the toolbar item wraps it). */
function styleButton(page: Page) {
  return toolbarItem(page, 'textStyle').locator('button')
}

/**
 * The text the text-style button shows for the block the caret is in. Asserted
 * through Playwright rather than read once: the toolbar reappears where it was,
 * so a single read can land before Editor.js has re-checked the new block and
 * still see the previous block's label.
 */
function styleLabel(page: Page) {
  return toolbarItem(page, 'textStyle').locator('.flow-text-style-label')
}

test.describe('Inline formatting with a real backend', () => {
  test.describe.configure({ mode: 'serial' })

  test.skip(({ browserName }) => browserName !== 'chromium', 'Validated in Chromium')

  test('highlights and colours a selection, in the DOM and in stored block JSON', async ({ page }) => {
    test.setTimeout(300_000)

    const workspace = await startWorkspace(page, {
      file: 'inline-formatting',
      title: 'Inline Formatting',
      body: BODY,
    })

    try {
      // 1. Highlight. The tool wraps the selection immediately, and the mark has
      // to survive Editor.js's sanitizer on the way back out of the block.
      await selectWord(page, 'Highlight this word.', 'this')
      await activateTool(page, 'highlight')

      // Scoped to the paragraph body, so the toolbar's own controls are never
      // part of the assertion.
      const mark = editor(page).locator('.ce-paragraph mark')
      await expect(mark).toHaveText('this')
      // The holder paints the mark itself; the browser default is unreadable on
      // the dark background.
      expect(await mark.evaluate((el) => window.getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')

      // 2. Text colour: the palette opens on the wrapped run and stores the
      // palette token rather than a resolved colour.
      await selectWord(page, 'Colour this word.', 'this')
      await activateTool(page, 'textColor')

      const picker = page.locator('.flow-ink-picker')
      await expect(picker.locator('[aria-label="Text colour: teal"]')).toBeVisible()
      await picker.locator('[aria-label="Text colour: teal"]').click()
      await expect(picker).toHaveCount(0)

      const coloured = editor(page).locator('.ce-paragraph span[style*="--flow-ink-teal"]')
      await expect(coloured).toHaveText('this')
      await expect(coloured).toHaveAttribute('style', 'color: var(--flow-ink-teal)')

      // The token resolves through the theme, so the same run keeps its meaning
      // in both. The `.dark` class on <html> is what the app's theme switch sets.
      const lightColour = await coloured.evaluate((el) => window.getComputedStyle(el).color)
      expect(lightColour).toBe('rgb(15, 118, 110)')
      const darkColour = await page.evaluate(() => {
        document.documentElement.classList.add('dark')
        const span = document.querySelector('[aria-label="Document body editor"] .ce-paragraph span[style]')
        const color = span === null ? null : window.getComputedStyle(span).color
        document.documentElement.classList.remove('dark')
        return color
      })
      expect(darkColour).toBe('rgb(45, 212, 191)')

      // 3. Both marks reach the store: the block JSON is what export, preview
      // and the next session read.
      await expect
        .poll(async () => paragraphTexts((await readDocument(workspace.url, workspace.note.id)).blocks))
        .toEqual([
          'Highlight <mark>this</mark> word.',
          'Colour <span style="color: var(--flow-ink-teal)">this</span> word.',
        ])
    } finally {
      await workspace.cleanup()
    }
  })

  test('shows one block-style menu per block, with no built-in duplicate', async ({ page }) => {
    test.setTimeout(300_000)

    const workspace = await startWorkspace(page, {
      file: 'toolbar-controls',
      title: 'Toolbar Controls',
      body: TOOLBAR_BODY,
    })

    try {
      // 1. A paragraph. The text-style control is the block-style control, and
      // Editor.js's own "Convert to" item is absent — the heading tool takes
      // the global inline toolbar, and Editor.js only prepends that item to a
      // per-block list.
      await selectWord(page, 'Paragraph with a word here.', 'with')
      await expect(toolbarItem(page, 'textStyle')).toBeVisible()
      await expect(styleLabel(page)).toHaveText('¶')
      expect(await toolbarItem(page, 'convert-to').count()).toBe(0)
      // Named as a style, and carrying the caret that says it opens a menu,
      // rather than reading as a bare block-conversion glyph.
      expect(await styleButton(page).getAttribute('title')).toBe('Text style')
      await expect(toolbarItem(page, 'textStyle').locator('.flow-text-style-caret')).toHaveText('▾')

      // Highlight is a marker glyph: the old `H` label sat next to `H2`/`H3` in
      // this same toolbar. Text colour keeps its `A` with a colour bar, so the
      // pair reads the way it does in a document editor.
      const highlight = toolbarItem(page, 'highlight')
      expect(await highlight.locator('svg').count()).toBe(1)
      expect((await highlight.innerText()).trim()).toBe('')
      await expect(toolbarItem(page, 'textColor')).toContainText('A')

      // The menu names itself, so the control's job needs no tooltip. Opening it
      // closes the toolbar, so this comes last for this block.
      await activateTool(page, 'textStyle')
      await expect(page.locator('.flow-turn-into-title')).toHaveText('Text style')
      await expect(page.locator('.flow-turn-into-option')).toHaveCount(6)
      await page.keyboard.press('Escape')

      // 2. A heading, which used to show *both* block-style controls: the
      // built-in conversion dropdown and ours. Now it shows one.
      await selectWord(page, 'Heading with a word here.', 'with', 'h2')
      await expect(toolbarItem(page, 'textStyle')).toBeVisible()
      expect(await toolbarItem(page, 'convert-to').count()).toBe(0)
      await expect(styleLabel(page)).toHaveText('H2')
      expect(await styleButton(page).getAttribute('title')).toBe('Text style')
      // And the reference picker reaches a heading too, instead of being silently
      // missing there.
      await expect(toolbarItem(page, 'reference')).toBeVisible()

      // 3. A list item, where the control is now the only way back to another
      // style: it shows the list glyph instead of hiding itself.
      await selectWord(page, 'list with a word here', 'with', '.cdx-nested-list__item-content')
      await expect(toolbarItem(page, 'textStyle')).toBeVisible()
      await expect(styleLabel(page)).toHaveText('•')
      await expect(toolbarItem(page, 'highlight')).toBeVisible()
      await expect(toolbarItem(page, 'reference')).toBeVisible()
    } finally {
      await workspace.cleanup()
    }
  })

  test('turns a paragraph into a heading, keeping its inline marks', async ({ page }) => {
    test.setTimeout(300_000)

    const workspace = await startWorkspace(page, {
      file: 'turn-into',
      title: 'Turn Into',
      body: TURN_INTO_BODY,
    })

    try {
      // Give the paragraph an inline mark first, so the conversion has to carry
      // it across the block swap.
      await selectWord(page, 'Turn this into a heading.', 'this')
      await activateTool(page, 'highlight')
      await expect(editor(page).locator('.ce-paragraph mark')).toHaveText('this')

      // The control shows the style the block already has, and offers every
      // style the toolbar can apply: paragraph, the three heading levels
      // markdown round-trips, list and quote.
      await selectWord(page, 'Turn this into a heading.', 'heading')
      await activateTool(page, 'textStyle')

      const menu = page.locator('.flow-turn-into')
      await expect(menu.locator('[data-style="paragraph"]')).toHaveAttribute('aria-current', 'true')
      await expect(menu.locator('.flow-turn-into-option')).toHaveCount(6)
      await menu.locator('[data-style="h2"]').click()
      await expect(menu).toHaveCount(0)

      // The block was replaced in place: same text, same mark, heading size.
      const heading = editor(page).locator('h2')
      await expect(heading).toHaveText('Turn this into a heading.')
      await expect(heading.locator('mark')).toHaveText('this')
      expect(await heading.evaluate((el) => Number.parseFloat(window.getComputedStyle(el).fontSize))).toBeCloseTo(22, 0)

      // And the store holds a header block at level 2 (before the conversion it
      // was a paragraph, which is what this asserts changed).
      await expect
        .poll(async () => {
          const block = (await readDocument(workspace.url, workspace.note.id)).blocks[0]
          const data = block.data ?? {}
          return { type: block.type, level: String(data.level ?? ''), text: String(data.text ?? '') }
        })
        .toEqual({ type: 'header', level: '2', text: 'Turn <mark>this</mark> into a heading.' })
    } finally {
      await workspace.cleanup()
    }
  })

  test('converts a paragraph into a list and a quote, in both directions', async ({ page }) => {
    test.setTimeout(300_000)

    const workspace = await startWorkspace(page, {
      file: 'block-styles',
      title: 'Block Styles',
      body: BLOCK_STYLE_BODY,
    })

    /** The first block's `type` and the inline HTML that carries the mark. */
    const storedBlock = async (): Promise<{ type: string; html: string }> => {
      const block = (await readDocument(workspace.url, workspace.note.id)).blocks[0]
      const data = (block.data ?? {}) as { text?: string; items?: Array<{ content?: string }> }
      const html = block.type === 'nested-list' ? String(data.items?.[0]?.content ?? '') : String(data.text ?? '')
      return { type: block.type, html }
    }

    /**
     * The whole stored block, fields included. A conversion that writes the
     * content into the wrong field leaves a stray one behind (`text` on a list
     * block), which reading a single field would not notice.
     */
    const storedBlockData = async (): Promise<{ type: string; data: unknown }> => {
      const block = (await readDocument(workspace.url, workspace.note.id)).blocks[0]
      return { type: block.type, data: block.data }
    }

    try {
      // A mark to carry across every conversion.
      await selectWord(page, 'Style this paragraph.', 'this')
      await activateTool(page, 'highlight')
      await expect(editor(page).locator('.ce-paragraph mark')).toHaveText('this')

      // Paragraph -> list. The list tool's data field is `items`, so a text
      // override would be ignored: the content has to arrive as an item.
      await selectWord(page, 'Style this paragraph.', 'this')
      await activateTool(page, 'textStyle')
      const menu = page.locator('.flow-turn-into')
      await menu.locator('[data-style="list"]').click()
      await expect(menu).toHaveCount(0)

      const listItem = editor(page).locator('.cdx-nested-list__item-content').first()
      await expect(listItem).toHaveText('Style this paragraph.')
      await expect(listItem.locator('mark')).toHaveText('this')
      await expect.poll(storedBlock).toEqual({
        type: 'nested-list',
        html: 'Style <mark>this</mark> paragraph.',
      })
      await expect.poll(storedBlockData).toEqual({
        type: 'nested-list',
        data: {
          items: [{ content: 'Style <mark>this</mark> paragraph.', items: [] }],
          style: 'unordered',
        },
      })

      // List -> quote. The list exports its items' content; the quote stores it
      // in `text`.
      await selectWord(page, 'Style this paragraph.', 'this', '.cdx-nested-list__item-content')
      await activateTool(page, 'textStyle')
      await expect(page.locator('.flow-turn-into-option[data-style="list"]')).toHaveAttribute(
        'aria-current',
        'true',
      )
      await expect(page.locator('.flow-turn-into-option')).toHaveCount(6)
      await page.locator('.flow-turn-into-option[data-style="quote"]').click()

      const quote = editor(page).locator('.cdx-quote__text').first()
      await expect(quote).toHaveText('Style this paragraph.')
      await expect(quote.locator('mark')).toHaveText('this')
      // The trailing space is the list tool's own: its export joins each item as
      // `content + ' ' + children`, so the last item ends with one. The control
      // carries exactly what Editor.js's own conversion would have carried —
      // the unit suite pins that against the list tool's `conversionConfig`.
      await expect.poll(storedBlock).toEqual({
        type: 'quote',
        html: 'Style <mark>this</mark> paragraph. ',
      })

      // Quote -> paragraph, back where it started.
      await selectWord(page, 'Style this paragraph.', 'this', '.cdx-quote__text')
      await activateTool(page, 'textStyle')
      await page.locator('.flow-turn-into-option[data-style="paragraph"]').click()

      await expect(editor(page).locator('.ce-paragraph')).toHaveText('Style this paragraph.')
      await expect(editor(page).locator('.ce-paragraph mark')).toHaveText('this')
      await expect.poll(storedBlock).toEqual({
        type: 'paragraph',
        html: 'Style <mark>this</mark> paragraph. ',
      })
    } finally {
      await workspace.cleanup()
    }
  })
})
