/**
 * Overlay lifetime contract for the diagram block tools.
 *
 * Both tools open a full-screen editor by appending it to `document.body`
 * (Mermaid also registers a document `keydown` listener, Excalidraw mounts a
 * React root). Editor.js calls `removed()` when the block leaves the document
 * and `destroy()` when the editor itself is destroyed, and `destroy()` never
 * fires `removed()` — so both hooks must release the overlay. Before this
 * contract existed the Mermaid overlay stayed in `document.body` holding the
 * block instance, and the Excalidraw overlay kept a live React root mounted.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ExcalidrawBlock } from './ExcalidrawBlock'
import { MermaidBlock } from './MermaidBlock'

// The Excalidraw package is a heavy real React app; stub it so the test covers
// this block's overlay lifetime (append → unmount → remove) rather than the
// drawing engine. `react-dom/client` is wrapped to observe the unmount.
const root = vi.hoisted(() => ({ created: 0, unmount: vi.fn() }))

vi.mock('@excalidraw/excalidraw', () => ({ Excalidraw: () => null }))
vi.mock('@excalidraw/excalidraw/index.css', () => ({}))
vi.mock('react-dom/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom/client')>()
  return {
    ...actual,
    createRoot: (element: HTMLElement) => {
      root.created += 1
      const mounted = actual.createRoot(element)
      const unmount = mounted.unmount.bind(mounted)
      mounted.unmount = () => {
        root.unmount()
        unmount()
      }
      return mounted
    },
  }
})

const api = {} as never

function mermaidBlock(): MermaidBlock {
  return new MermaidBlock({ data: { code: 'graph TD;\n  A-->B;', lang: 'mermaid' }, api })
}

function excalidrawBlock(): ExcalidrawBlock {
  return new ExcalidrawBlock({ data: { code: '', lang: 'excalidraw' }, api })
}

function overlayCount(selector: string): number {
  return document.querySelectorAll(selector).length
}

/** Render a Mermaid block and open its source editor, as a click would. */
function openMermaidEditor(): { block: MermaidBlock; holder: HTMLElement } {
  const block = mermaidBlock()
  const holder = block.render()
  holder.querySelector<HTMLButtonElement>('.flow-mermaid-block-open')?.click()
  return { block, holder }
}

beforeEach(() => {
  root.created = 0
  root.unmount.mockClear()
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('diagram overlay teardown', () => {
  it('removes the Mermaid source editor when the block is removed', () => {
    const { block } = openMermaidEditor()
    expect(overlayCount('.flow-mermaid-editor-overlay')).toBe(1)

    block.removed()

    expect(overlayCount('.flow-mermaid-editor-overlay')).toBe(0)
  })

  it('removes the Mermaid source editor when the editor is destroyed', () => {
    const { block } = openMermaidEditor()
    expect(overlayCount('.flow-mermaid-editor-overlay')).toBe(1)

    block.destroy()

    expect(overlayCount('.flow-mermaid-editor-overlay')).toBe(0)
  })

  it('is idempotent when removed() and destroy() both run', () => {
    const { block } = openMermaidEditor()

    block.removed()
    expect(() => block.destroy()).not.toThrow()
    expect(overlayCount('.flow-mermaid-editor-overlay')).toBe(0)
  })

  it('detaches the overlay keydown listener on teardown', () => {
    const { block } = openMermaidEditor()
    const removeListener = vi.spyOn(document, 'removeEventListener')

    block.destroy()

    expect(removeListener).toHaveBeenCalledWith('keydown', expect.any(Function))
  })

  it('clears every pending chart timer on teardown', () => {
    // Asserted through clearTimeout rather than a pending-timer count: jsdom
    // schedules a timer of its own on focus(), which would pollute the count.
    const clearTimeout = vi.spyOn(window, 'clearTimeout')
    const { block } = openMermaidEditor()

    block.destroy()

    // One debounce for the inline preview, one for the overlay preview.
    expect(clearTimeout).toHaveBeenCalledTimes(2)
    expect(document.querySelectorAll('.flow-mermaid-editor-overlay').length).toBe(0)
  })

  it('does not rebuild the block controls when teardown closes the overlay', () => {
    const { block, holder } = openMermaidEditor()
    const titleField = holder.querySelector('.flow-diagram-title')
    expect(titleField).not.toBeNull()

    block.destroy()

    // A re-mounted field would be a different element inside the detached holder.
    expect(holder.querySelector('.flow-diagram-title')).toBe(titleField)
  })

  it('keeps a single Mermaid editor open at a time', () => {
    const block = mermaidBlock()
    const holder = block.render()
    const editButton = holder.querySelector<HTMLButtonElement>('.flow-mermaid-block-open')
    editButton?.click()
    editButton?.click()

    expect(overlayCount('.flow-mermaid-editor-overlay')).toBe(1)

    block.destroy()

    expect(overlayCount('.flow-mermaid-editor-overlay')).toBe(0)
  })

  it('removes the Excalidraw canvas and unmounts its React root when destroyed', async () => {
    const block = excalidrawBlock()
    const holder = block.render()
    holder.querySelector<HTMLButtonElement>('.flow-excalidraw-block-open')?.click()
    expect(overlayCount('.flow-excalidraw-overlay')).toBe(1)

    await vi.waitFor(() => expect(root.created).toBe(1))

    block.destroy()

    await vi.waitFor(() => expect(overlayCount('.flow-excalidraw-overlay')).toBe(0))
    expect(root.unmount).toHaveBeenCalledTimes(1)
  })
})
