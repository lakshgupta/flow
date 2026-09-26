/**
 * Excalidraw drawing block tool.
 *
 * Stores the same JSON envelope the app's excalidraw sections persist
 * (`{ elements, appState, files, flowTitle, flowCanvasHeight }`) inside a
 * code block with `lang: 'excalidraw'`, which the markdown codec maps to/from
 * ` ```excalidraw ` fenced blocks — so drawings round-trip to markdown.
 *
 * The canvas lazy-loads the shared `@excalidraw/excalidraw` bundle (same
 * pattern as the existing excalidraw section, keeping the main chunk small)
 * and edits in a fixed-position overlay; the block itself shows a summary
 * card. A tiny React root mounts the canvas without dragging React into the
 * tool class itself.
 */

import type { API, BlockTool, BlockToolData } from '@editorjs/editorjs'

export interface ExcalidrawBlockData extends BlockToolData {
  code: string
  lang: string
}

type SceneEnvelope = {
  elements?: unknown[]
  flowTitle?: unknown
}

/** Parse the envelope defensively; corrupt content yields an empty scene. */
function parseEnvelope(text: string): { elementCount: number; title: string } {
  try {
    const data = JSON.parse(text) as SceneEnvelope
    return {
      elementCount: Array.isArray(data.elements) ? data.elements.length : 0,
      title: typeof data.flowTitle === 'string' ? data.flowTitle : '',
    }
  } catch {
    return { elementCount: 0, title: '' }
  }
}

export class ExcalidrawBlock implements BlockTool {
  private api: API
  private data: ExcalidrawBlockData
  private readOnly: boolean
  private nodes: { holder: HTMLElement; summary: HTMLElement | null } = {
    holder: null as unknown as HTMLElement,
    summary: null,
  }

  static get toolbox() {
    return {
      title: 'Excalidraw drawing',
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><circle cx="11" cy="11" r="2"/></svg>',
    }
  }

  static get isReadOnlySupported() {
    return true
  }

  constructor({ data, api, readOnly }: { data?: Partial<ExcalidrawBlockData>; api: API; readOnly?: boolean }) {
    this.api = api
    this.readOnly = readOnly === true
    this.data = { code: data?.code ?? '', lang: 'excalidraw' }
  }

  render(): HTMLElement {
    const holder = document.createElement('div')
    holder.classList.add('flow-excalidraw-block')

    const summary = document.createElement('div')
    summary.classList.add('flow-excalidraw-block-summary')
    this.renderSummary(summary)

    if (!this.readOnly) {
      const openButton = document.createElement('button')
      openButton.type = 'button'
      openButton.classList.add('flow-excalidraw-block-open')
      openButton.textContent = 'Open drawing canvas'
      openButton.addEventListener('click', () => this.openCanvas())
      holder.appendChild(openButton)
    }

    holder.appendChild(summary)
    this.nodes = { holder, summary }
    return holder
  }

  private renderSummary(summary: HTMLElement): void {
    const { elementCount, title } = parseEnvelope(this.data.code)
    summary.textContent = title
      ? `Drawing: ${title} (${elementCount} element${elementCount === 1 ? '' : 's'})`
      : elementCount > 0
        ? `Drawing (${elementCount} element${elementCount === 1 ? '' : 's'})`
        : 'Empty drawing — open the canvas to sketch.'
  }

  /** Mount the Excalidraw canvas in a modal overlay and edit the scene. */
  private openCanvas(): void {
    const overlay = document.createElement('div')
    overlay.classList.add('flow-excalidraw-overlay')

    const panel = document.createElement('div')
    panel.classList.add('flow-excalidraw-panel')

    const canvasHost = document.createElement('div')
    canvasHost.classList.add('flow-excalidraw-canvas-host')

    const close = () => {
      void rootUnmountPromise.then(() => {
        overlay.remove()
      })
    }
    const closeButton = document.createElement('button')
    closeButton.type = 'button'
    closeButton.textContent = 'Close editor'
    closeButton.classList.add('flow-excalidraw-close')
    closeButton.addEventListener('click', close)

    panel.appendChild(canvasHost)
    panel.appendChild(closeButton)
    overlay.appendChild(panel)
    document.body.appendChild(overlay)

    // Lazy-load React (already in the bundle) and Excalidraw, then render the
    // canvas with the persisted scene; serialize back on every change so the
    // envelope in this.data stays current (saved on block save).
    const rootMountPromise = Promise.all([
      import('react'),
      import('react-dom/client'),
      import('@excalidraw/excalidraw'),
      import('@excalidraw/excalidraw/index.css'),
    ])
      .then(async ([React, { createRoot }, excalidraw]) => {
        const { Excalidraw } = excalidraw
        let initialScene: unknown = { elements: [], appState: null, files: {} }
        try {
          initialScene = JSON.parse(this.data.code) as unknown
        } catch {
          // keep empty scene
        }
        const root = createRoot(canvasHost)
        // Excalidraw's props are strict (readonly element arrays, typed scene
        // state); the envelope is intentionally loose JSON, so cast at this
        // boundary — parse errors above already fall back to an empty scene.
        /* eslint-disable @typescript-eslint/no-explicit-any */
        root.render(
          React.createElement(Excalidraw, {
            initialData: initialScene as any,
            onChange: (
              elements: readonly unknown[],
              appState: any,
              files: any,
            ) => {
              const envelope = {
                type: 'excalidraw',
                version: 2,
                source: 'flow',
                elements,
                appState: { viewBackgroundColor: appState?.viewBackgroundColor },
                files,
                flowCanvasHeight: 480,
              }
              this.data.code = JSON.stringify(envelope)
              if (this.nodes.summary) this.renderSummary(this.nodes.summary)
            },
          }),
        )
        /* eslint-enable @typescript-eslint/no-explicit-any */
        return root
      })
      .catch(() => null)

    const rootUnmountPromise = rootMountPromise.then((root) => {
      if (root) root.unmount()
    })

    // Clicking the dim backdrop closes without needing the button.
    overlay.addEventListener('pointerdown', (event) => {
      if (event.target === overlay) close()
    })
    void this.api
  }

  save(): ExcalidrawBlockData {
    return { code: this.data.code, lang: 'excalidraw' }
  }
}
