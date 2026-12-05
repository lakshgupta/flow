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
  runFlow,
  startProcess,
  waitForEditorReady,
  waitForServer,
  type StartedProcess,
} from './real-harness'

/**
 * Real-browser writing-column suite.
 *
 * Run it with `npm run test:editor:real`. Editor.js injects its own layout CSS
 * at runtime (`.codex-editor__redactor`, `.ce-block__content`, and
 * `.ce-toolbar__content` are all capped at `650px; margin: 0 auto`), so whether
 * the override in `styles/editor.css` still wins, whether the block controls stay
 * inside the pane, and how the column behaves in a narrowed thread panel or a
 * small viewport can only be measured in a browser.
 *
 * Before the override was complete, a 982px pane held a 650px column with a
 * 148px gutter on each side — the block content cap was the one that was
 * missing. The column now keeps one lane on the left for both block controls:
 * the `+` and the drag handle sit side by side just left of the text, because
 * the block-settings menu the handle opens extends leftward from it. The pane's
 * left padding is that lane plus 4px (`3.5rem`+4px), the right side a slim
 * `1rem`+4px gutter. Below Editor.js's own 650px breakpoint it moves those
 * controls inside the text column, so both sides collapse.
 */

// Headings stop at level 3: both markdown codecs cap ATX headings there
// (`MaxHeadingLevel`), so a `#### …` line imports as a verbatim block instead of
// a header. Levels 1-3 are therefore the ones the editor can produce and the
// ones whose rendered size this suite pins.
const BODY = `# Width probe

## Level two probe

### Level three probe

Alpha paragraph for the width probe.

Beta paragraph for the width probe.
`

/** The narrowest thread panel the app allows (`MIN_THREAD_PANEL_WIDTH_PX`). */
const MIN_PANEL_WIDTH = 420

type Rect = { left: number; right: number; width: number }

type ColumnGeometry = {
  pane: Rect | null
  text: Rect | null
  toolbarContent: Rect | null
  actions: Rect | null
  plus: Rect | null
  settings: Rect | null
  hOverflow: number
}

/** Computed heading sizes, in px, next to the body text they head. */
type HeadingScale = { levels: number[]; paragraph: number }

/**
 * Read the rendered heading scale. Editor.js writes `<h1 class="ce-header">`…
 * per level, and the holder's body text is 16px, so this is the measurement
 * that catches "every heading looks like a paragraph" (Tailwind Preflight
 * resets h1-h6 to `font-size: inherit` unless the holder styles them).
 */
async function measureHeadingScale(page: Page): Promise<HeadingScale> {
  return await page.evaluate(() => {
    const fontSize = (selector: string): number => {
      const el = document.querySelector(selector)
      if (el === null) return 0
      return Number.parseFloat(window.getComputedStyle(el).fontSize)
    }

    return {
      levels: [1, 2, 3].map((level) => fontSize(`.flow-editor-content h${level}`)),
      paragraph: fontSize('.flow-editor-content .ce-paragraph'),
    }
  })
}

/**
 * Measure the column and the controls. Focusing a block is what makes Editor.js
 * show its toolbar, and the `+` / drag buttons are the reason the column
 * keeps a right gutter at all, so they have to be measured while visible.
 */
async function measureColumn(page: Page): Promise<ColumnGeometry> {
  await page.locator(`${documentBodySelector} .ce-paragraph`).first().click()
  await page.waitForTimeout(450)

  return await page.evaluate(() => {
    const rect = (selector: string) => {
      const el = document.querySelector(selector)
      if (el === null) return null
      const r = el.getBoundingClientRect()
      return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) }
    }
    return {
      pane: rect('.flow-editor-content'),
      text: rect('.ce-paragraph'),
      toolbarContent: rect('.ce-toolbar__content'),
      actions: rect('.ce-toolbar__actions'),
      plus: rect('.ce-toolbar__plus'),
      settings: rect('.ce-toolbar__settings-btn'),
      hOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }
  })
}

/**
 * Both block controls sit left of the text, side by side, in one lane. This is
 * the desktop arrangement (`651px` and up); below Editor.js's own breakpoint it
 * moves both buttons inside the text column, so it does not apply there.
 */
function assertControlLanes({ text, plus, settings }: {
  text: Rect
  plus: Rect
  settings: Rect
}): void {
  expect(plus.right).toBeLessThanOrEqual(text.left)
  expect(settings.right).toBeLessThanOrEqual(text.left)
  expect(settings.left).toBeGreaterThanOrEqual(plus.right)
}

/** Every measurement this suite makes, checked the same way. */
function assertColumn(geometry: ColumnGeometry): {
  pane: Rect
  text: Rect
  toolbarContent: Rect
  actions: Rect
  plus: Rect
  settings: Rect
} {
  const { pane, text, toolbarContent, actions, plus, settings } = geometry
  expect(pane).not.toBeNull()
  expect(text).not.toBeNull()
  expect(toolbarContent).not.toBeNull()
  expect(actions).not.toBeNull()
  expect(plus).not.toBeNull()
  expect(settings).not.toBeNull()
  if (
    pane === null ||
    text === null ||
    toolbarContent === null ||
    actions === null ||
    plus === null ||
    settings === null
  ) {
    throw new Error('editor geometry not measurable')
  }

  // The toolbar stays aligned with the text it belongs to.
  expect(toolbarContent.left).toBe(text.left)
  // The `+` and the drag handle stay inside the pane's left lane; if it is too
  // narrow they hang over the pane's edge or drift into the text. (Below 650px
  // Editor.js moves them inside the text column.)
  expect(actions.left).toBeGreaterThanOrEqual(pane.left)
  expect(actions.right).toBeLessThanOrEqual(pane.right)
  expect(plus.left).toBeGreaterThanOrEqual(pane.left)
  expect(plus.right).toBeLessThanOrEqual(pane.right)
  expect(settings.left).toBeGreaterThanOrEqual(pane.left)
  expect(settings.right).toBeLessThanOrEqual(pane.right)
  // Nothing overflows the page horizontally.
  expect(geometry.hOverflow).toBe(0)

  return { pane, text, toolbarContent, actions, plus, settings }
}

test.describe('Writing column with a real backend', () => {
  test.describe.configure({ mode: 'serial' })

  test.skip(({ browserName }) => browserName !== 'chromium', 'Validated in Chromium')

  test('uses the pane at desktop, minimum-panel, and mobile widths', async ({ page }) => {
    test.setTimeout(300_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-width-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await runFlow(binaryPath, workspacePath, ['init'])
      await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])

      await createNote(binaryPath, workspacePath, {
        file: 'width-note',
        graph: 'graph1',
        title: 'Width Note',
        description: 'Writing column geometry',
        body: BODY,
      })

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      await page.setViewportSize({ width: 1280, height: 900 })
      await page.goto(url)
      await openDocumentFromTree(page, 'graph1', 'width-note')
      await waitForEditorReady(page)

      // 1. Desktop: the column uses the pane instead of stopping at 650px.
      const desktop = assertColumn(await measureColumn(page))
      expect(desktop.pane.width).toBeGreaterThan(900)
      expect(desktop.text.width).toBeGreaterThan(desktop.pane.width - 130)
      // The left margin holds both block controls: 3.5rem + 4px. It used to be a
      // 4rem gutter, and then a 2rem lane with the drag handle on the right —
      // which put the settings menu off to the left of the pane.
      const desktopLeftMargin = desktop.text.left - desktop.pane.left
      expect(desktopLeftMargin).toBeGreaterThanOrEqual(58)
      expect(desktopLeftMargin).toBeLessThanOrEqual(62)
      // The right side is only a slim gutter (1rem + 4px); no control lives
      // there, so the text column keeps that width.
      const desktopGutter = desktop.pane.right - desktop.text.right
      expect(desktopGutter).toBeGreaterThanOrEqual(18)
      expect(desktopGutter).toBeLessThanOrEqual(22)
      assertControlLanes(desktop)

      // Every heading level has its own size, and the top levels stand clearly
      // above the body text they head.
      const scale = await measureHeadingScale(page)
      expect(scale.levels).toHaveLength(3)
      for (let index = 1; index < scale.levels.length; index += 1) {
        expect(scale.levels[index]).toBeLessThan(scale.levels[index - 1])
      }
      expect(scale.levels[0]).toBeCloseTo(28, 0)
      expect(scale.levels[1]).toBeCloseTo(22, 0)
      expect(scale.levels[2]).toBeCloseTo(18, 0)
      expect(scale.paragraph).toBeCloseTo(16, 0)
      expect(scale.levels[0]).toBeGreaterThan(scale.paragraph * 1.5)
      expect(scale.levels[2]).toBeGreaterThan(scale.paragraph)

      // The `+` sits at the pane's left edge, so the toolbox it opens has to
      // anchor there and still land inside the pane.
      await page.locator(`${documentBodySelector} .ce-paragraph`).first().click()
      await page.waitForTimeout(300)
      await page.locator('.ce-toolbar__plus').first().click()
      const toolbox = page.locator('.ce-toolbox .ce-popover--opened .ce-popover__container').first()
      await expect(toolbox).toBeVisible()
      const toolboxBox = await toolbox.boundingBox()
      expect(toolboxBox).not.toBeNull()
      if (toolboxBox) {
        expect(toolboxBox.x).toBeGreaterThanOrEqual(desktop.pane.left)
        expect(toolboxBox.x + toolboxBox.width).toBeLessThanOrEqual(desktop.pane.right)
      }
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)

      // The drag handle is in that same left lane, so the block-settings menu it
      // anchors opens leftward from it — the reason the handle is not on the
      // right — and still has to stay inside the pane.
      await page.locator(`${documentBodySelector} .ce-paragraph`).first().click()
      await page.waitForTimeout(300)
      await page.locator('.ce-toolbar__settings-btn').first().click()
      const settingsMenu = page
        .locator('.ce-settings .ce-popover--opened .ce-popover__container')
        .first()
      await expect(settingsMenu).toBeVisible()
      const settingsMenuBox = await settingsMenu.boundingBox()
      expect(settingsMenuBox).not.toBeNull()
      if (settingsMenuBox) {
        expect(settingsMenuBox.x).toBeGreaterThanOrEqual(desktop.pane.left)
        expect(settingsMenuBox.x + settingsMenuBox.width).toBeLessThanOrEqual(desktop.pane.right)
      }
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)

      // 2. The narrowest thread panel. An expanded thread ignores
      // `--thread-panel-width` (`flex: 1 1 auto`), so restore the thread width
      // first, then drag the resize handle past the minimum and let it clamp.
      const restore = page.getByRole('button', { name: 'Restore thread width' })
      if ((await restore.count()) > 0) {
        await restore.first().click()
        await page.waitForTimeout(400)
      }
      const handle = page.locator('.thread-panel-resize-handle').first()
      const handleBox = await handle.boundingBox()
      expect(handleBox).not.toBeNull()
      if (handleBox) {
        const y = handleBox.y + handleBox.height / 2
        await page.mouse.move(handleBox.x + handleBox.width / 2, y)
        await page.mouse.down()
        // Drag well past the minimum so the app's own clamp decides the width.
        await page.mouse.move(120, y, { steps: 12 })
        await page.mouse.up()
        await page.waitForTimeout(400)
      }

      const narrow = assertColumn(await measureColumn(page))
      // The drag really narrowed the panel, down to the 420px minimum.
      expect(narrow.pane.width).toBeLessThan(MIN_PANEL_WIDTH)
      expect(narrow.pane.width).toBeGreaterThan(340)
      // The column is still usable, and the gutter settled back to its floor
      // rather than staying a fixed share of an ever-smaller column.
      expect(narrow.text.width).toBeGreaterThan(260)
      const narrowLeftMargin = narrow.text.left - narrow.pane.left
      expect(narrowLeftMargin).toBeGreaterThanOrEqual(58)
      expect(narrowLeftMargin).toBeLessThanOrEqual(62)
      const narrowGutter = narrow.pane.right - narrow.text.right
      expect(narrowGutter).toBeGreaterThanOrEqual(18)
      expect(narrowGutter).toBeLessThanOrEqual(22)
      assertControlLanes(narrow)

      // 3. Below Editor.js's 650px breakpoint it moves the controls inside the
      // text column, so the reserved gutter buys nothing and is given back.
      await page.setViewportSize({ width: 375, height: 667 })
      await page.waitForTimeout(500)

      const mobile = assertColumn(await measureColumn(page))
      expect(mobile.pane.width).toBeLessThan(400)
      expect(mobile.text.width).toBeGreaterThan(mobile.pane.width * 0.85)
      // Both gutters collapse together once Editor.js moves the controls inside
      // the column, so the narrow layout stays balanced.
      const mobileLeft = mobile.text.left - mobile.pane.left
      const mobileRight = mobile.pane.right - mobile.text.right
      expect(Math.abs(mobileLeft - mobileRight)).toBeLessThanOrEqual(4)
    } finally {
      await server?.stop()
      await rm(workspacePath, { recursive: true, force: true })
    }
  })
})
