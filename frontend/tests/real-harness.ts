/**
 * Shared harness for the real-browser Playwright suites.
 *
 * These specs do not mock the API: they build the real CLI, launch
 * `flow service` against a throwaway workspace, and drive Chromium against the
 * served UI. Content assertions go through the HTTP API — the canonical
 * database is the only copy of a document (Markdown is export-only and no
 * longer written on mutation), so reading a `.md` file would assert against a
 * file the app never produces.
 *
 * The Go binary and the frontend bundle are built once per worker and cached
 * for the whole run, so several spec files can share one build.
 */

import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { expect, type Page } from '@playwright/test'

const currentFilePath = fileURLToPath(import.meta.url)
export const testsRoot = path.dirname(currentFilePath)
export const frontendRoot = path.resolve(testsRoot, '..')
export const repoRoot = path.resolve(frontendRoot, '..')
const flowBinaryPath = path.join(os.tmpdir(), 'flow-playwright-e2e-bin')

/**
 * The editor is an Editor.js instance: the ProseMirror DOM the older suites
 * targeted (`.ProseMirror[aria-label="Document body editor"]`) no longer
 * exists, and Editor.js blocks render as `.ce-block` children of
 * `.codex-editor` inside the labelled holder.
 */
export const documentBodySelector = '[aria-label="Document body editor"] .codex-editor'

let flowBinaryPromise: Promise<string> | null = null

export type StartedProcess = {
  child: ReturnType<typeof spawn>
  stop: () => Promise<void>
  output: () => string
}

export type CreatedNote = {
  id: string
}

export type FlowBlock = {
  type: string
  data?: Record<string, unknown>
}

export type DocumentResponse = {
  id: string
  type: string
  graph: string
  title: string
  body: string
  blocks: FlowBlock[]
  links?: Array<{ node: string; context?: string; relationships?: string[] }>
}

export function runCommand(command: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd }, (error, stdout, stderr) => {
      if (error !== null) {
        reject(new Error(`${command} ${args.join(' ')} failed\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
        return
      }

      resolve(stdout)
    })
  })
}

/** Build the frontend bundle and the CLI once per worker, then reuse it. */
export async function ensureFlowBinary(): Promise<string> {
  if (flowBinaryPromise !== null) {
    return flowBinaryPromise
  }

  flowBinaryPromise = (async () => {
    await runCommand('npm', ['run', 'build'], frontendRoot)
    await runCommand('go', ['build', '-o', flowBinaryPath, './cmd/flow'], repoRoot)
    return flowBinaryPath
  })()

  return flowBinaryPromise
}

export async function getFreePort(): Promise<number> {
  const net = await import('node:net')

  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        server.close(() => reject(new Error('Unable to allocate a loopback port')))
        return
      }

      const { port } = address
      server.close((error) => {
        if (error !== undefined) {
          reject(error)
          return
        }

        resolve(port)
      })
    })
  })
}

export function runFlow(binaryPath: string, workspacePath: string, args: string[]): Promise<string> {
  return runCommand(binaryPath, args, workspacePath)
}

/** `flow init` + `flow configure --gui-port`, the setup every suite needs. */
export async function initializeWorkspace(binaryPath: string, workspacePath: string, port: number): Promise<void> {
  await runFlow(binaryPath, workspacePath, ['init'])
  await runFlow(binaryPath, workspacePath, ['configure', '--gui-port', String(port)])
}

export async function createNote(binaryPath: string, workspacePath: string, options: {
  file: string
  graph: string
  title: string
  description: string
  body: string
}): Promise<CreatedNote> {
  const output = await runFlow(binaryPath, workspacePath, [
    'create',
    'note',
    '--file', options.file,
    '--graph', options.graph,
    '--title', options.title,
    '--description', options.description,
    '--body', options.body,
  ])

  const createdPathMatch = output.match(/Created\s+note\s+document\s+at\s+(.+)$/m)
  if (createdPathMatch?.[1] === undefined) {
    throw new Error(`Unable to parse created document path from output:\n${output}`)
  }

  // The reported path is where the document would be exported; the document
  // itself lives in the store under the `<graph>/<file>` id.
  const graphPrefix = options.graph.replace(/\/+$/, '')
  return { id: `${graphPrefix}/${options.file}` }
}

export function startProcess(binaryPath: string, workspacePath: string): StartedProcess {
  const child = spawn(binaryPath, ['service', '--serve-internal'], {
    cwd: workspacePath,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stdout = ''
  let stderr = ''
  let exitResolve: (() => void) | null = null
  const exited = new Promise<void>((resolve) => {
    exitResolve = resolve
  })

  child.stdout?.on('data', (chunk: Buffer | string) => {
    stdout += chunk.toString()
  })
  child.stderr?.on('data', (chunk: Buffer | string) => {
    stderr += chunk.toString()
  })
  child.once('exit', () => {
    exitResolve?.()
  })

  return {
    child,
    output: () => `STDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
    stop: async () => {
      if (child.exitCode !== null) {
        await exited
        return
      }

      child.kill('SIGTERM')
      await Promise.race([exited, delay(5_000)])

      if (child.exitCode === null) {
        child.kill('SIGKILL')
        await exited
      }
    },
  }
}

export async function waitForServer(url: string, server: StartedProcess): Promise<void> {
  const deadline = Date.now() + 30_000

  while (Date.now() < deadline) {
    if (server.child.exitCode !== null) {
      throw new Error(`GUI server exited before startup.\n${server.output()}`)
    }

    try {
      const response = await fetch(`${url}/api/workspace`)
      if (response.ok) {
        return
      }
    } catch {
      // Keep polling until the server starts or times out.
    }

    await delay(250)
  }

  throw new Error(`Timed out waiting for ${url}.\n${server.output()}`)
}

// ---------------------------------------------------------------------------
// Store-backed assertions
// ---------------------------------------------------------------------------

/** Read a document from the canonical store through the HTTP API. */
export async function readDocument(url: string, documentId: string): Promise<DocumentResponse> {
  const response = await fetch(`${url}/api/documents/${encodeURIComponent(documentId)}`)
  if (!response.ok) {
    throw new Error(`GET /api/documents/${documentId} failed with ${response.status}`)
  }

  return await response.json() as DocumentResponse
}

/** Read a document, or null when it no longer exists. */
export async function readDocumentOrNull(url: string, documentId: string): Promise<DocumentResponse | null> {
  const response = await fetch(`${url}/api/documents/${encodeURIComponent(documentId)}`)
  if (response.status === 404) {
    return null
  }
  if (!response.ok) {
    throw new Error(`GET /api/documents/${documentId} failed with ${response.status}`)
  }

  return await response.json() as DocumentResponse
}

/** Paragraph texts in order, so paragraph structure is comparable. */
export function paragraphTexts(blocks: FlowBlock[]): string[] {
  return blocks
    .filter((block) => block.type === 'paragraph')
    .map((block) => String((block.data ?? {}).text ?? ''))
}

/**
 * The canvas is opt-in per graph (`gui.graphCanvasEnabled`), so a spec that
 * asserts canvas behaviour has to turn it on the way the tree menu does.
 */
export async function enableGraphCanvas(url: string, graphPath: string): Promise<void> {
  const response = await fetch(`${url}/api/graphs/${encodeURIComponent(graphPath)}/canvas-disabled`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ disabled: false }),
  })

  if (!response.ok) {
    throw new Error(`Enabling the canvas for ${graphPath} failed with ${response.status}`)
  }
}

/**
 * Upload a file through the real upload endpoint and return the stored asset
 * URL. `documentPath` places the file beside that document, which is what the
 * editor's own uploader does.
 */
export async function uploadAsset(url: string, filePath: string, documentPath?: string): Promise<string> {
  const bytes = await readFile(filePath)
  const formData = new FormData()
  formData.append('file', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), path.basename(filePath))

  const endpoint = documentPath === undefined
    ? `${url}/api/files`
    : `${url}/api/files?documentPath=${encodeURIComponent(documentPath)}`
  const response = await fetch(endpoint, { method: 'POST', body: formData })
  if (!response.ok) {
    throw new Error(`Uploading ${filePath} failed with ${response.status}`)
  }

  const payload = await response.json() as { url: string }
  return payload.url
}

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------

/**
 * Bring the content tree back into the left sidebar.
 *
 * Opening a document swaps the sidebar to that document's table of contents,
 * so reaching another document first requires returning to the tree.
 */
export async function showContentTree(page: Page): Promise<void> {
  const back = page.getByRole('button', { name: 'Back to content tree' })
  if ((await back.count()) > 0 && await back.first().isVisible()) {
    await back.first().click()
  }
}

/** Wait until the content tree has rendered a graph row the user can click. */
export async function waitForGraphRow(page: Page, graphPath: string) {
  const row = page.locator(`[data-graph-path="${graphPath}"]:visible`).first()
  const deadline = Date.now() + 20_000

  while (Date.now() < deadline) {
    if ((await row.count()) > 0 && await row.isVisible()) {
      return row
    }

    await showContentTree(page)
    await delay(200)
  }

  await expect(row).toBeVisible({ timeout: 5_000 })
  return row
}

/** Click a graph row in the content tree (which opens its canvas). */
export async function openGraphFromTree(page: Page, graphPath: string): Promise<void> {
  const row = await waitForGraphRow(page, graphPath)
  await row.locator('a[data-sidebar="menu-sub-button"]').first().click()
}

/** Expand a graph row so its documents are reachable in the content tree. */
export async function expandGraphInTree(page: Page, graphPath: string): Promise<void> {
  const row = await waitForGraphRow(page, graphPath)
  const chevron = row.locator('button.graph-tree-chevron').first()
  if ((await chevron.count()) > 0 && (await chevron.getAttribute('aria-label')) === 'Expand') {
    await chevron.click()
  }
}

/** Open a document by its tree label (the file name). */
export async function openDocumentFromTree(page: Page, graphPath: string, fileName: string): Promise<void> {
  await expandGraphInTree(page, graphPath)
  const label = page.getByText(`${fileName}.md`, { exact: true }).first()
  await expect(label).toBeVisible({ timeout: 20_000 })
  await label.click()
}

/**
 * Append a paragraph through the editor the way a user does: caret at the end
 * of the last paragraph, Enter, then type.
 *
 * The typing matters: Editor.js reports `onChange` when a block's saved data
 * changes, so a paragraph that is inserted and never typed into is not a
 * content change the app can observe (and carries no content to lose).
 */
export async function appendParagraph(page: Page, text: string): Promise<void> {
  const editor = page.locator(documentBodySelector).first()
  const lastParagraph = editor.locator('.ce-paragraph').last()
  await lastParagraph.click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type(text)
}

/**
 * Wait until the Editor.js instance has rendered its document.
 *
 * Editor.js accepts no block insertions before its initial render completes,
 * so a spec that drives the editor (dropping or pasting a file, pressing keys)
 * has to wait for the first block — otherwise the interaction looks delivered
 * while the resulting block is silently dropped.
 */
export async function waitForEditorReady(page: Page): Promise<void> {
  await expect(page.locator(`${documentBodySelector} .ce-paragraph`).first()).toBeVisible({ timeout: 20_000 })
}

/** Paragraph texts currently rendered in the editor. */
export async function editorParagraphTexts(page: Page): Promise<string[]> {
  await expect(page.locator(documentBodySelector).first()).toBeVisible()
  return await page.locator(`${documentBodySelector} .ce-paragraph`).allInnerTexts()
}
