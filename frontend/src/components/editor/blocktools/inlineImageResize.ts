/**
 * Resize a picture that lives inside a block's own text.
 *
 * A picture chosen with `/` inside a list item stays in that item's text: the
 * item keeps its marker and the picture renders under the text of the same
 * block. That also means the picture has no block of its own, so it cannot use
 * the image block's resize tune (`ImageResizeTune`) — its width rides on the
 * `<img>` element as a percentage of the item's text column.
 *
 * The grip appears on the picture's bottom-right corner while the pointer is
 * over the picture, and does the same job as the resize grip of an image block:
 *
 *   - dragging it changes the width (15–100% of the text column);
 *   - ← / → on the focused grip change it by 5 points;
 *   - double-clicking the grip returns the picture to its own size.
 *
 * The width is written as an inline `style` on the `<img>`, which the item's own
 * `input` handler reads back into its data, so it rides in `blocks_json` with
 * the rest of the block. Markdown keeps it as raw inline HTML
 * (`blockEditor/imageWidth.ts`), because `![alt](url)` has no width.
 *
 * The grip lives in the block's content column, never inside the editable text,
 * so it cannot end up in the saved HTML.
 */

import { normalizeImageWidth } from '../../../blockEditor/imageWidth'

const IMAGE = 'img'
const EDITABLE = '[contenteditable="true"]'
const CONTENT = '.ce-block__content'
const GRIP_CLASS = 'flow-inline-image-resize'
/** Side of the square grip, in CSS pixels; matches the block grip. */
const GRIP_SIZE = 22
/** Keyboard step, in width points. */
const KEY_STEP = 5

/** The editable text element a picture sits in, or null. */
function textOf(image: HTMLImageElement): HTMLElement | null {
  return image.closest<HTMLElement>(EDITABLE)
}

/** The picture under an event target, when it sits in a block's own text. */
function imageOf(target: EventTarget | null): HTMLImageElement | null {
  const element = target instanceof Element ? target : null
  const image = element?.closest(IMAGE)
  return image instanceof HTMLImageElement && textOf(image) !== null ? image : null
}

/**
 * Put the caret in front of a picture or behind it, at the boundary itself.
 *
 * A click on a picture inside text does not give the writer a caret before it:
 * the browser leaves the caret where it was, so text typed after that click
 * landed after the picture. The half that was clicked decides the side.
 */
export function placeCaretBeside(image: HTMLImageElement, after: boolean): void {
  const text = textOf(image)
  if (text === null) return
  text.focus({ preventScroll: true })
  const range = document.createRange()
  if (after) range.setStartAfter(image)
  else range.setStartBefore(image)
  range.collapse(true)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

/** The text column a width percentage is measured against. */
function columnWidth(text: HTMLElement): number {
  const style = window.getComputedStyle(text)
  return (
    text.clientWidth -
    (Number.parseFloat(style.paddingLeft) || 0) -
    (Number.parseFloat(style.paddingRight) || 0)
  )
}

/** Write a width onto the picture; `0` returns it to its own size. */
export function applyInlineImageWidth(image: HTMLImageElement, width: number): void {
  const level = normalizeImageWidth(width)
  if (level === 0) image.style.removeProperty('width')
  else image.style.width = `${level}%`
}

/** Current width of a picture, as a percentage of the text column. */
export function readInlineImageWidth(image: HTMLElement | null): number {
  return normalizeImageWidth(image?.style.width)
}

/**
 * Tell the block its text changed: the list item tool stores its whole content
 * HTML, and Editor.js marks a block changed from the same `input` event.
 */
function notifyChange(text: HTMLElement): void {
  text.dispatchEvent(new Event('input', { bubbles: true }))
}

export class InlineImageResize {
  private readonly holder: HTMLElement
  private grip: HTMLButtonElement | null = null
  private image: HTMLImageElement | null = null
  private detachDrag: (() => void) | null = null

  constructor(holder: HTMLElement) {
    this.holder = holder
    holder.addEventListener('pointerdown', this.handlePointerDown, true)
    holder.addEventListener('pointermove', this.handlePointerMove)
    holder.addEventListener('pointerleave', this.handlePointerLeave)
    window.addEventListener('scroll', this.handlePointerLeave, true)
  }

  destroy(): void {
    this.holder.removeEventListener('pointerdown', this.handlePointerDown, true)
    this.holder.removeEventListener('pointermove', this.handlePointerMove)
    this.holder.removeEventListener('pointerleave', this.handlePointerLeave)
    window.removeEventListener('scroll', this.handlePointerLeave, true)
    this.detachDrag?.()
    this.grip?.remove()
    this.grip = null
    this.image = null
  }

  /**
   * A click on the picture puts the caret on the side that was clicked: the
   * left half in front of the picture, the right half behind it. Without this
   * the caret stayed at the end of the item, so text could not go in front.
   */
  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return
    if (event.target === this.grip) return
    const image = imageOf(event.target)
    if (image === null) return
    const rect = image.getBoundingClientRect()
    if (!(rect.width > 0)) return
    event.preventDefault()
    this.show(image)
    placeCaretBeside(image, event.clientX - rect.left > rect.width / 2)
  }

  /** Show the grip on the picture under the pointer, hide it everywhere else. */
  private readonly handlePointerMove = (event: PointerEvent): void => {
    // A drag owns the pointer: the grip must not jump to another picture.
    if (this.detachDrag !== null) return
    const target = event.target instanceof Element ? event.target : null
    if (target !== null && target === this.grip) return
    const image = imageOf(event.target)
    if (image !== null && this.holder.contains(image)) {
      this.show(image)
      return
    }
    this.hide()
  }

  private readonly handlePointerLeave = (): void => {
    if (this.detachDrag !== null) return
    this.hide()
  }

  private ensureGrip(): HTMLButtonElement {
    if (this.grip !== null) return this.grip
    const grip = document.createElement('button')
    grip.type = 'button'
    grip.className = GRIP_CLASS
    grip.setAttribute('aria-label', 'Resize image')
    grip.title = 'Drag to resize (or use ← / →, double-click for the image’s own size)'
    grip.addEventListener('pointerdown', (event) => this.startDrag(event))
    grip.addEventListener('keydown', (event) => this.handleKeyDown(event))
    grip.addEventListener('dblclick', (event) => {
      event.preventDefault()
      const image = this.image
      if (image === null) return
      applyInlineImageWidth(image, 0)
      this.notify(image)
    })
    this.grip = grip
    return grip
  }

  private show(image: HTMLImageElement): void {
    const content = image.closest<HTMLElement>(CONTENT)
    if (content === null) return
    const grip = this.ensureGrip()
    if (grip.parentElement !== content) content.appendChild(grip)
    this.image = image
    grip.dataset.visible = 'true'
    this.place(image, content)
  }

  /** Keep the grip on the picture's bottom-right corner as its size changes. */
  private place(image: HTMLImageElement, content: HTMLElement): void {
    const grip = this.grip
    if (grip === null) return
    const contentRect = content.getBoundingClientRect()
    const imageRect = image.getBoundingClientRect()
    grip.style.left = `${imageRect.right - contentRect.left - GRIP_SIZE}px`
    grip.style.top = `${imageRect.bottom - contentRect.top - GRIP_SIZE}px`
  }

  private hide(): void {
    if (this.grip !== null) this.grip.dataset.visible = 'false'
    this.image = null
  }

  private notify(image: HTMLImageElement): void {
    const text = textOf(image)
    if (text !== null) notifyChange(text)
  }

  private setWidth(image: HTMLImageElement, width: number): void {
    applyInlineImageWidth(image, width)
    const content = image.closest<HTMLElement>(CONTENT)
    if (content !== null) this.place(image, content)
  }

  private handleKeyDown(event: KeyboardEvent): void {
    const image = this.image
    if (image === null) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    event.stopPropagation()
    const text = textOf(image)
    const column = text === null ? 0 : columnWidth(text)
    const current = readInlineImageWidth(image)
    // With no width yet the picture sits at its own size; measure that in the
    // column so the first press does not jump to full width.
    const rendered = image.getBoundingClientRect().width
    const base = current > 0 || column <= 0 ? current : Math.round((rendered / column) * 100)
    this.setWidth(image, base + (event.key === 'ArrowRight' ? KEY_STEP : -KEY_STEP))
    this.notify(image)
  }

  private startDrag(event: PointerEvent): void {
    const image = this.image
    if (image === null || event.button !== 0) return
    const text = textOf(image)
    const column = text === null ? 0 : columnWidth(text)
    if (!(column > 0)) return

    event.preventDefault()
    event.stopPropagation()

    const startWidth = image.getBoundingClientRect().width
    const startX = event.clientX
    const ownerDocument = this.holder.ownerDocument
    let moved = false

    const onMove = (moveEvent: PointerEvent): void => {
      moved = true
      this.setWidth(image, ((startWidth + moveEvent.clientX - startX) / column) * 100)
    }
    const onEnd = (): void => {
      ownerDocument.removeEventListener('pointermove', onMove)
      ownerDocument.removeEventListener('pointerup', onEnd)
      ownerDocument.removeEventListener('pointercancel', onEnd)
      this.detachDrag = null
      // One change event per gesture, not one per pointer move.
      if (moved) this.notify(image)
    }

    this.detachDrag = onEnd
    ownerDocument.addEventListener('pointermove', onMove)
    ownerDocument.addEventListener('pointerup', onEnd)
    ownerDocument.addEventListener('pointercancel', onEnd)
    try {
      (event.target as Element | null)?.setPointerCapture?.(event.pointerId)
    } catch {
      // Pointer capture is an optimization; document listeners still track it.
    }
  }
}

/** Install the grip on every picture that lives in a block's text. */
export function installInlineImageResize(holder: HTMLElement): InlineImageResize {
  return new InlineImageResize(holder)
}
