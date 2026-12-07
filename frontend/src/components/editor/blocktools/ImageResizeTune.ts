/**
 * Image resize tune.
 *
 * `@editorjs/image` renders whatever size the file happens to be, and its data
 * shape belongs to the package, so the chosen width lives in the tune channel:
 * `tunes.flowImageSize = { width }` (a percentage of the image column, `0`
 * meaning the image's natural size). The tune renders a corner grip on the
 * image itself for pointer resizing and a "Reset image size" row in the block
 * settings menu. The width rides in `blocks_json` with the rest of the block,
 * and markdown carries it on a `<!-- flow-image-width: N -->` line (see
 * `blockEditor/imageWidth`).
 *
 * The tune is attached only to the `image` tool (see `editorTools.ts`), so
 * other blocks never carry the extra tune data.
 */

import type { BlockAPI } from '@editorjs/editorjs'

import {
  MAX_IMAGE_WIDTH,
  MIN_IMAGE_WIDTH,
  normalizeImageAlign,
  normalizeImageWidth,
  type ImageAlign,
} from '../../../blockEditor/imageWidth'
import type { BlockTuneMenuItem } from './BlockIndentTune'

// Re-exported so the tune stays the one place callers reach for its rules.
export { MAX_IMAGE_WIDTH, MIN_IMAGE_WIDTH, normalizeImageWidth }

const MEDIA_SELECTOR = '.image-tool__image-picture'
const CONTAINER_SELECTOR = '.image-tool__image'

const RESET_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/></svg>'

const ALIGN_LEFT_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M3 12h10M3 18h14"/></svg>'

const ALIGN_CENTER_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M7 12h10M5 18h14"/></svg>'

const ALIGN_FULL_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/></svg>'

/**
 * Write width and alignment onto the image media element and record them on
 * the tool. `full` ignores the stored width (it spans the column); `left`
 * pins the image to the column's left edge and `center` centers it.
 */
export function applyImageLayout(root: HTMLElement, width: unknown, align: unknown): void {
  const level = normalizeImageWidth(width)
  const position = normalizeImageAlign(align)
  const media = root.querySelector<HTMLElement>(MEDIA_SELECTOR)
  if (media !== null) {
    if (position === 'full') {
      media.style.width = '100%'
    } else if (level === 0) {
      media.style.removeProperty('width')
    } else {
      media.style.width = `${level}%`
    }

    if (position === 'left') {
      media.style.marginLeft = '0'
      media.style.marginRight = 'auto'
    } else if (position === 'center') {
      media.style.marginLeft = 'auto'
      media.style.marginRight = 'auto'
    } else {
      media.style.marginLeft = '0'
      media.style.marginRight = '0'
    }
  }
  root.dataset.flowImageWidth = String(level)
  root.dataset.flowImageAlign = position
}

/** Write one width onto the image media element, keeping its alignment. */
export function applyImageWidth(root: HTMLElement, width: unknown): void {
  applyImageLayout(root, width, readImageAlign(root))
}

/** Current width from the rendered image column. */
export function readImageWidth(root: HTMLElement | null): number {
  return normalizeImageWidth(root?.dataset.flowImageWidth)
}

/** Current alignment from the rendered image column (`left` when unset). */
export function readImageAlign(root: HTMLElement | null): ImageAlign {
  return normalizeImageAlign(root?.dataset.flowImageAlign)
}

/** Add the corner grip once per image container; later renders reuse it. */
function ensureResizeHandle(root: HTMLElement): HTMLButtonElement | null {
  const container = root.querySelector<HTMLElement>(CONTAINER_SELECTOR)
  if (container === null) return null

  const existing = container.querySelector<HTMLButtonElement>(':scope > .flow-image-resize')
  if (existing !== null) return existing

  const handle = root.ownerDocument.createElement('button')
  handle.type = 'button'
  handle.className = 'flow-image-resize'
  handle.setAttribute('contenteditable', 'false')
  handle.setAttribute('aria-label', 'Resize image')
  handle.title = 'Drag to resize (or use ← / →)'
  container.appendChild(handle)
  return handle
}

type ImageResizeTuneOptions = {
  block?: BlockAPI
  data?: { width?: unknown; align?: unknown }
}

export class ImageResizeTune {
  static get isTune(): boolean {
    return true
  }

  private readonly block?: BlockAPI
  private width: number
  private align: ImageAlign
  private root: HTMLElement | null = null
  private detach: (() => void) | null = null

  constructor({ block, data }: ImageResizeTuneOptions) {
    this.block = block
    this.width = normalizeImageWidth(data?.width)
    this.align = normalizeImageAlign(data?.align)
  }

  /**
   * Persist the rendered width. Dragging changes the DOM without opening the
   * settings menu, so the image itself is the live state.
   */
  save(): { width: number; align: ImageAlign } {
    const rendered = this.root?.dataset.flowImageWidth
    if (rendered !== undefined) this.width = normalizeImageWidth(rendered)
    if (this.root?.dataset.flowImageAlign !== undefined) this.align = readImageAlign(this.root)
    return { width: this.width, align: this.align }
  }

  /** Apply the stored layout and install the grip on a freshly rendered image. */
  wrap(content: HTMLElement): HTMLElement {
    const root = content.matches('.image-tool')
      ? content
      : content.querySelector<HTMLElement>('.image-tool') ?? content
    this.root = root
    applyImageLayout(root, this.width, this.align)
    this.attach(root)
    return content
  }

  /**
   * Alignment rows (radio group) plus a reset row while the image is resized.
   * Alignment is always offered, so every image can be centered or stretched
   * without dragging first.
   */
  render(): BlockTuneMenuItem[] {
    this.width = readImageWidth(this.root) || this.width
    if (this.root?.dataset.flowImageAlign !== undefined) this.align = readImageAlign(this.root)

    const rows: BlockTuneMenuItem[] = [
      {
        icon: ALIGN_LEFT_ICON,
        title: 'Align left',
        isActive: this.align === 'left',
        toggle: 'image-align',
        onActivate: () => this.changeAlign('left'),
      },
      {
        icon: ALIGN_CENTER_ICON,
        title: 'Align center',
        isActive: this.align === 'center',
        toggle: 'image-align',
        onActivate: () => this.changeAlign('center'),
      },
      {
        icon: ALIGN_FULL_ICON,
        title: 'Full width',
        isActive: this.align === 'full',
        toggle: 'image-align',
        onActivate: () => this.changeAlign('full'),
      },
    ]
    if (this.width > 0) {
      rows.push({
        icon: RESET_ICON,
        title: 'Reset image size',
        onActivate: () => {
          this.setWidth(0)
          this.block?.dispatchChange()
        },
      })
    }
    return rows
  }

  private attach(root: HTMLElement): void {
    const handle = ensureResizeHandle(root)
    if (handle === null) return
    this.detach?.()
    const onPointerDown = (event: PointerEvent): void => this.startResize(event, root, handle)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      event.stopPropagation()
      const current = readImageWidth(root) || MAX_IMAGE_WIDTH
      this.setWidth(current + (event.key === 'ArrowRight' ? 5 : -5))
      this.block?.dispatchChange()
    }
    handle.addEventListener('pointerdown', onPointerDown)
    handle.addEventListener('keydown', onKeyDown)
    this.detach = () => {
      handle.removeEventListener('pointerdown', onPointerDown)
      handle.removeEventListener('keydown', onKeyDown)
      this.detach = null
    }
  }

  private setWidth(width: number): void {
    const next = normalizeImageWidth(width)
    // Dragging away from full width starts from a real width again; otherwise
    // the full-width rule would keep the image at 100% while the grip moves.
    if (next > 0 && this.align === 'full') this.align = 'center'
    this.width = next
    this.apply()
  }

  private changeAlign(align: ImageAlign): void {
    this.align = normalizeImageAlign(align)
    this.apply()
    this.block?.dispatchChange()
  }

  private apply(): void {
    if (this.root !== null) applyImageLayout(this.root, this.width, this.align)
  }

  private startResize(event: PointerEvent, root: HTMLElement, handle: HTMLElement): void {
    if (event.button !== 0) return
    const media = root.querySelector<HTMLElement>(MEDIA_SELECTOR)
    const container = root.querySelector<HTMLElement>(CONTAINER_SELECTOR)
    if (media === null || container === null) return

    event.preventDefault()
    event.stopPropagation()

    const computed = window.getComputedStyle(container)
    const innerWidth =
      container.clientWidth -
      (Number.parseFloat(computed.paddingLeft) || 0) -
      (Number.parseFloat(computed.paddingRight) || 0)
    if (!(innerWidth > 0)) return

    const startWidth = media.getBoundingClientRect().width
    const startX = event.clientX
    const pointerId = event.pointerId
    const ownerDocument = root.ownerDocument
    let moved = false

    const onMove = (moveEvent: PointerEvent): void => {
      if (pointerId !== undefined && moveEvent.pointerId !== pointerId) return
      moved = true
      this.setWidth(((startWidth + moveEvent.clientX - startX) / innerWidth) * 100)
    }
    const onEnd = (): void => {
      ownerDocument.removeEventListener('pointermove', onMove)
      ownerDocument.removeEventListener('pointerup', onEnd)
      ownerDocument.removeEventListener('pointercancel', onEnd)
      // One change event at the end of the gesture, not one per pointer move.
      if (moved) this.block?.dispatchChange()
    }

    ownerDocument.addEventListener('pointermove', onMove)
    ownerDocument.addEventListener('pointerup', onEnd)
    ownerDocument.addEventListener('pointercancel', onEnd)
    try {
      handle.setPointerCapture(event.pointerId)
    } catch {
      // Pointer capture is an optimization; document listeners still track it.
    }
  }
}
