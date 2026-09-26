import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import {
  documentBodySelector,
  createNote,
  ensureFlowBinary,
  getFreePort,
  initializeWorkspace,
  openDocumentFromTree,
  readDocument,
  startProcess,
  uploadAsset,
  waitForEditorReady,
  waitForServer,
  type FlowBlock,
  type StartedProcess,
} from './real-harness'

/**
 * Real-browser image upload suite for the Editor.js image tool.
 *
 * The ProseMirror-era version of this file mocked the API and drove a Vite dev
 * server (`page.goto('/')` against `baseURL: http://localhost:5174`, which
 * `playwright.config.ts` never starts). This suite instead uses the shared
 * real-browser harness: it builds the CLI, launches `flow service` against a
 * throwaway workspace, and asserts uploads through the real `/api/files`
 * endpoint and the store.
 *
 * Run it with `npm run test:editor:real` (Chromium only).
 */

/** A 1×1 PNG — small enough to inline, valid enough to render. */
const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0x60, 0x00, 0x00, 0x00,
  0x02, 0x00, 0x01, 0xe5, 0x27, 0xde, 0xfc,
])

const IMAGE_BLOCK_PICTURE = `${documentBodySelector} .image-tool__image-picture`

/** The url of the image the editor is currently rendering. */
async function renderedImageURL(page: Page): Promise<string> {
  const picture = page.locator(IMAGE_BLOCK_PICTURE).first()
  await expect(picture).toBeVisible({ timeout: 20_000 })
  const src = await picture.getAttribute('src')
  if (src === null || src === '') {
    throw new Error('the image block rendered without a src')
  }
  return src
}

/**
 * Create the two notes every test works with: the upload target and a second
 * document to navigate to.
 */
async function seedWorkspace(binaryPath: string, workspacePath: string): Promise<{ galleryId: string }> {
  const gallery = await createNote(binaryPath, workspacePath, {
    file: 'gallery',
    graph: 'execution',
    title: 'Gallery',
    description: 'Image upload target',
    body: 'Gallery body\n',
  })
  await createNote(binaryPath, workspacePath, {
    file: 'inspector',
    graph: 'execution',
    title: 'Inspector',
    description: 'Navigation target',
    body: 'Inspector body\n',
  })
  return { galleryId: gallery.id }
}

/**
 * Read a document from the store, forcing the editor to flush first: opening
 * another document is a teardown path, and the pending edit is persisted before
 * the editor is replaced.
 */
async function readStoreBlocks(page: Page, url: string, documentId: string): Promise<FlowBlock[]> {
  await openDocumentFromTree(page, 'execution', 'inspector')
  await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Inspector')
  return (await readDocument(url, documentId)).blocks
}

/** Dispatch a synthetic drop carrying one real file, as a drag from the OS does. */
async function dropFile(page: Page, file: { name: string; type: string; bytes: Buffer }): Promise<void> {
  await page.locator(documentBodySelector).first().click()
  await page.evaluate(
    ({ selector, name, type, bytes }) => {
      const holder = document.querySelector(selector)
      if (holder === null) {
        throw new Error('editor holder not found')
      }

      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([new Uint8Array(bytes)], name, { type }))
      const event = new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true })
      holder.dispatchEvent(event)
    },
    { selector: documentBodySelector, name: file.name, type: file.type, bytes: Array.from(file.bytes) },
  )
}

/**
 * Dispatch a synthetic paste carrying one real image file.
 *
 * Editor.js resolves the block a paste belongs to from `event.target` (it
 * walks up from the target to the block wrapper), so the event goes to the
 * current paragraph rather than the editor holder — a paste on the holder finds
 * no block and is dropped on the floor.
 */
async function pasteImageFile(page: Page, name: string, bytes: Buffer): Promise<void> {
  const paragraph = page.locator(`${documentBodySelector} .ce-paragraph`).last()
  await paragraph.click()
  await paragraph.evaluate(
    (target, { fileName, data }) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([new Uint8Array(data)], fileName, { type: 'image/png' }))
      const event = new ClipboardEvent('paste', { clipboardData: dataTransfer, bubbles: true, cancelable: true })
      target.dispatchEvent(event)
    },
    { fileName: name, data: Array.from(bytes) },
  )
}

/** Wait for the next upload POST to `/api/files` and return its stored url. */
function nextUpload(page: Page) {
  return page.waitForResponse((response) => {
    return response.url().includes('/api/files') && response.request().method() === 'POST'
  })
}

test.describe('Image upload with the real backend', () => {
  test.describe.configure({ mode: 'serial' })

  // Chromium only, matching the other real suites.
  test.skip(({ browserName }) => browserName !== 'chromium', 'Validated in Chromium')

  test('uploads a dropped image through the real endpoint and stores the image block', async ({ page }) => {
    test.setTimeout(180_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-workspace-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await initializeWorkspace(binaryPath, workspacePath, port)
      const { galleryId } = await seedWorkspace(binaryPath, workspacePath)

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.goto(url)
      await openDocumentFromTree(page, 'execution', 'gallery')
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Gallery')
      await waitForEditorReady(page)

      const upload = nextUpload(page)
      await dropFile(page, { name: 'dropped.png', type: 'image/png', bytes: TINY_PNG })
      const uploadResponse = await upload
      expect(uploadResponse.ok()).toBeTruthy()

      // The upload pipeline returned a workspace asset URL, and the editor
      // renders it inside the image tool (not a raw <img> the tool discarded).
      // `page.request` resolves relative paths against `baseURL` (the unused
      // dev-server port), so the asset check goes to the served origin.
      const uploadedURL = await renderedImageURL(page)
      expect(uploadedURL).toContain('/api/files?path=')
      expect((await page.request.get(`${url}${uploadedURL}`)).ok()).toBeTruthy()

      const blocks = await readStoreBlocks(page, url, galleryId)
      const imageBlocks = blocks.filter((block) => block.type === 'image')
      expect(imageBlocks).toHaveLength(1)
      // The image tool's own shape: the file lives under `file`, the alt text
      // under `caption`.
      expect(imageBlocks[0]?.data).toMatchObject({ file: { url: uploadedURL } })
    } finally {
      if (server !== null) {
        await server.stop()
      }

      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  test('uploads an image chosen from the block file picker', async ({ page }) => {
    test.setTimeout(180_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-workspace-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await initializeWorkspace(binaryPath, workspacePath, port)
      const { galleryId } = await seedWorkspace(binaryPath, workspacePath)

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.goto(url)
      await openDocumentFromTree(page, 'execution', 'gallery')
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Gallery')
      await waitForEditorReady(page)

      // A user inserts an image from the toolbox: the block toolbar's “+” opens
      // the tool list, and picking Image makes the tool open the native file
      // picker. The item is addressed by its `data-item-name` (the registered
      // block key) rather than by title text, which several popover nodes share.
      const lastBlock = page.locator(`${documentBodySelector} .ce-block`).last()
      await lastBlock.hover()
      const addBlock = page.locator('.ce-toolbar__plus').first()
      await expect(addBlock).toBeVisible()
      await addBlock.click()

      const imageToolboxItem = page.locator('.ce-popover-item[data-item-name="image"]')
      await expect(imageToolboxItem).toBeVisible()

      const chooser = page.waitForEvent('filechooser')
      await imageToolboxItem.click()
      const fileChooser = await chooser

      const upload = nextUpload(page)
      await fileChooser.setFiles({ name: 'picked.png', mimeType: 'image/png', buffer: TINY_PNG })
      const uploadResponse = await upload
      expect(uploadResponse.ok()).toBeTruthy()

      const uploadedURL = await renderedImageURL(page)
      expect((await page.request.get(`${url}${uploadedURL}`)).ok()).toBeTruthy()

      const blocks = await readStoreBlocks(page, url, galleryId)
      const imageBlocks = blocks.filter((block) => block.type === 'image')
      expect(imageBlocks).toHaveLength(1)
      // The image tool's own shape: the file lives under `file`, the alt text
      // under `caption`.
      expect(imageBlocks[0]?.data).toMatchObject({ file: { url: uploadedURL } })
    } finally {
      if (server !== null) {
        await server.stop()
      }

      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  test('uploads an image pasted from the clipboard', async ({ page }) => {
    test.setTimeout(180_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-workspace-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await initializeWorkspace(binaryPath, workspacePath, port)
      await createNote(binaryPath, workspacePath, {
        file: 'gallery',
        graph: 'execution',
        title: 'Gallery',
        description: 'Image upload target',
        body: 'Gallery body\n',
      })

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.goto(url)
      await openDocumentFromTree(page, 'execution', 'gallery')
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Gallery')
      await waitForEditorReady(page)

      const upload = nextUpload(page)
      await pasteImageFile(page, 'pasted.png', TINY_PNG)
      const uploadResponse = await upload
      expect(uploadResponse.ok()).toBeTruthy()

      const uploadedURL = await renderedImageURL(page)
      expect((await page.request.get(`${url}${uploadedURL}`)).ok()).toBeTruthy()
    } finally {
      if (server !== null) {
        await server.stop()
      }

      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  // Not covered: pasting an image URL or an `<img>` HTML fragment.
  //
  // `@editorjs/image` declares paste patterns for both (`tags: [{img: {src}}]`,
  // `patterns: {image: /https?:…/}`), but Editor.js's paste handler skips any
  // paste whose target is a contenteditable block unless the clipboard carries
  // files ("native behaviour"), leaving it to the browser — so the tool's URL/
  // HTML paste paths are unreachable from the DOM in this app. A synthetic
  // `ClipboardEvent` cannot trigger the browser's own default paste either,
  // which is why there is no test here: verified by dispatching one against a
  // paragraph and observing that no image block is created and nothing is
  // uploaded. The paths that do reach the tool (file drop, file picker, pasted
  // image file, Wails URI drop) are covered above.

  test('inserts an image through the Wails URI-list drop binding', async ({ page }) => {
    test.setTimeout(180_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-workspace-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await initializeWorkspace(binaryPath, workspacePath, port)
      await createNote(binaryPath, workspacePath, {
        file: 'gallery',
        graph: 'execution',
        title: 'Gallery',
        description: 'Image upload target',
        body: 'Gallery body\n',
      })

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      // What the desktop binding returns for a dropped file: a real asset URL,
      // so the inserted image actually renders.
      const seedPath = path.join(workspacePath, 'uri-drop.png')
      await import('node:fs/promises').then((fs) => fs.writeFile(seedPath, TINY_PNG))
      const assetURL = await uploadAsset(url, seedPath, 'data/content/execution/gallery.md')

      // Simulate the Wails desktop webview (Linux WebKitGTK delivers dropped
      // files as `text/uri-list` and leaves `dataTransfer.files` empty).
      await page.addInitScript((boundURL) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const win = window as any
        win.__wailsURIDropCalls = []
        win.go = {
          desktop: {
            App: {
              UploadFileFromLocalPath(localURI: string, documentPath: string) {
                win.__wailsURIDropCalls.push({ localURI, documentPath })
                return Promise.resolve(boundURL)
              },
            },
          },
        }
      }, assetURL)

      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.goto(url)
      await openDocumentFromTree(page, 'execution', 'gallery')
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Gallery')
      await waitForEditorReady(page)

      const dropResult = await page.evaluate(async (selector) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const win = window as any
        const holder = document.querySelector(selector)
        if (holder === null) {
          throw new Error('editor holder not found')
        }

        const dataTransfer = new DataTransfer()
        dataTransfer.setData('text/uri-list', 'file:///home/user/Pictures/screenshot.png')
        const event = new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true })
        holder.dispatchEvent(event)

        await new Promise((resolve) => setTimeout(resolve, 1_000))
        return { calls: win.__wailsURIDropCalls }
      }, documentBodySelector)

      // The URI branch uploads through the desktop binding, not XHR.
      expect(dropResult.calls).toHaveLength(1)
      expect(dropResult.calls[0].localURI).toBe('file:///home/user/Pictures/screenshot.png')
      expect(typeof dropResult.calls[0].documentPath).toBe('string')

      const picture = page.locator(IMAGE_BLOCK_PICTURE).first()
      await expect(picture).toBeVisible({ timeout: 20_000 })
      await expect(picture).toHaveAttribute('src', assetURL)
    } finally {
      if (server !== null) {
        await server.stop()
      }

      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  test('deletes an image block from the block toolbox and drops it from the store', async ({ page }) => {
    test.setTimeout(180_000)

    const binaryPath = await ensureFlowBinary()
    const workspacePath = await mkdtemp(path.join(os.tmpdir(), 'flow-playwright-workspace-'))
    const port = await getFreePort()
    const url = `http://127.0.0.1:${port}`

    let server: StartedProcess | null = null

    try {
      await initializeWorkspace(binaryPath, workspacePath, port)
      const { galleryId } = await seedWorkspace(binaryPath, workspacePath)

      server = startProcess(binaryPath, workspacePath)
      await waitForServer(url, server)

      await page.setViewportSize({ width: 1600, height: 1000 })
      await page.goto(url)
      await openDocumentFromTree(page, 'execution', 'gallery')
      await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue('Gallery')
      await waitForEditorReady(page)

      const upload = nextUpload(page)
      await dropFile(page, { name: 'deletable.png', type: 'image/png', bytes: TINY_PNG })
      await upload
      const uploadedURL = await renderedImageURL(page)

      // The block toolbox is where Editor.js deletes a block; the image tool
      // itself only tunes border/background/stretch/caption. Items are matched
      // by `data-item-name` (their title text can be empty in this i18n build).
      const imageBlock = page
        .locator(`${documentBodySelector} .ce-block`)
        .filter({ has: page.locator('.image-tool__image-picture') })
        .first()
      await imageBlock.hover()
      await page.locator('.ce-toolbar__settings-btn').first().click()

      const deleteItem = page.locator('.ce-popover-item[data-item-name="delete"]').first()
      await expect(deleteItem).toBeVisible()
      await deleteItem.click()
      // The delete tune switches to a confirmation state in place; the second
      // click is the confirmation.
      await expect(deleteItem).toHaveClass(/ce-popover-item--confirmation/)
      await deleteItem.click()

      await expect(page.locator(IMAGE_BLOCK_PICTURE)).toHaveCount(0)

      // The deletion is a real document edit: the store no longer carries it.
      const blocks = await readStoreBlocks(page, url, galleryId)
      expect(blocks.filter((block) => block.type === 'image')).toHaveLength(0)
      expect(uploadedURL).toContain('/api/files?path=')
    } finally {
      if (server !== null) {
        await server.stop()
      }

      await rm(workspacePath, { recursive: true, force: true })
    }
  })
})
