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
 * the override in `styles.css` still wins, whether the block controls stay
 * inside the pane, and how the column behaves in a narrowed thread panel or a
 * small viewport can only be measured in a browser.
 *
 * Before the override was complete, a 982px pane held a 650px column with a
 * 148px gutter on each side — the block content cap was the one that was
 * missing. The column now reserves a single left gutter for the block controls:
 * `clamp(4rem, 8%, 4.5rem)`, dropped entirely below Editor.js's own 650px
 * breakpoint, where it moves those controls inside the text column.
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
 * show its toolbar, and the `+` / settings buttons are the reason the column
 * keeps a left gutter at all, so they have to be measured while visible.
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
      hOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }
  })
}

/** Every measurement this suite makes, checked the same way. */
function assertColumn(geometry: ColumnGeometry): {
  pane: Rect
  text: Rect
  toolbarContent: Rect
  actions: Rect
  plus: Rect
} {
  const { pane, text, toolbarContent, actions, plus } = geometry
  expect(pane).not.toBeNull()
  expect(text).not.toBeNull()
  expect(toolbarContent).not.toBeNull()
  expect(actions).not.toBeNull()
  expect(plus).not.toBeNull()
  if (pane === null || text === null || toolbarContent === null || actions === null || plus === null) {
    throw new Error('editor geometry not measurable')
  }

  // The toolbar stays aligned with the text it belongs to.
  expect(toolbarContent.left).toBe(text.left)
  // The + / settings buttons stay inside the pane, in the gutter the column
  // reserves for them; if that gutter is too small they hang over the sidebar.
  expect(actions.left).toBeGreaterThanOrEqual(pane.left)
  expect(plus.left).toBeGreaterThanOrEqual(pane.left)
  // Nothing overflows the page horizontally.
  expect(geometry.hOverflow).toBe(0)

  return { pane, text, toolbarContent, actions, plus }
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
      const desktopGutter = desktop.text.left - desktop.pane.left
      expect(desktopGutter).toBeGreaterThanOrEqual(60)
      expect(desktopGutter).toBeLessThanOrEqual(72)
      // The right margin is light: `clamp(1rem, 3vw, 2.5rem)`, so at this
      // 1280px viewport it is 3vw ≈ 38px — proportional to the window rather
      // than a fixed figure, and never as wide as the left gutter that has to
      // clear the block controls. (It used to be ~18px, which is the value a
      // loose range would let back in.)
      const desktopRightMargin = desktop.pane.right - desktop.text.right
      expect(desktopRightMargin).toBeGreaterThanOrEqual(35)
      expect(desktopRightMargin).toBeLessThanOrEqual(41)
      expect(desktopRightMargin).toBeLessThan(desktopGutter)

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
      const narrowGutter = narrow.text.left - narrow.pane.left
      expect(narrowGutter).toBeGreaterThanOrEqual(60)
      expect(narrowGutter).toBeLessThanOrEqual(72)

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
