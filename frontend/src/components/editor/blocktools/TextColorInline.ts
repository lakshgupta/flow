/**
 * Text colour inline tool.
 *
 * Wraps the selection in `<span style="color: var(--flow-ink-<tone>)">` and opens
 * a palette anchored to the freshly wrapped run. The stored value is the palette
 * *token*, not a hex value, so the same mark renders correctly in light and dark
 * themes and in every read-only surface (see `lib/editorInkPalette.ts`).
 *
 * Two rules shape the implementation:
 *
 *   - **Replace, never nest.** Applying a tone to text that is already coloured
 *     re-wraps the whole run instead of putting a second span inside the first,
 *     so a colour can be changed and removed but never stacked.
 *   - **The picker lives outside the editor.** `surround` wraps immediately and
 *     the palette is a body-level popover, so the block content never contains
 *     picker markup that an autosave could serialize.
 */

import type { API, InlineTool } from '@editorjs/editorjs'

import { trackInlinePicker } from './inlinePickerScope'

import { collectCellTextNodes, getMultiSelectedTableCells } from './tableCellSelection'
import {
  INK_TONES,
  findInkSpan,
  inkColorValue,
  inkStyleDeclaration,
  isInkStyle,
  unwrapElement,
  type InkTone,
} from '../../../lib/editorInkPalette'

const PICKER_CLASS = 'flow-ink-picker'
const OPTION_CLASS = 'flow-ink-picker-option'

/** Unwrap every ink span inside a fragment so a new colour never ends up nested. */
function stripInkSpans(root: ParentNode): void {
  for (const span of Array.from(root.querySelectorAll('span'))) {
    if (isInkStyle(span.getAttribute('style'))) {
      unwrapElement(span)
    }
  }
}

/**
 * Drop colour spans left holding nothing. Splitting a run (a selection that
 * covers only part of a coloured span) leaves the remainder behind with no
 * content, and an empty coloured span would otherwise be stored as a stray
 * `<span style="color: …"></span>` in the block JSON and the markdown.
 */
function pruneEmptyInkSpans(root: ParentNode): void {
  for (const span of Array.from(root.querySelectorAll('span'))) {
    if (isInkStyle(span.getAttribute('style')) && (span.textContent ?? '') === '') {
      span.remove()
    }
  }
}

export class TextColorInline implements InlineTool {
  private api: API
  private button: HTMLElement | null = null
  private picker: HTMLElement | null = null
  private untrackPicker: (() => void) | null = null

  static get isInline() {
    return true
  }

  static get title() {
    return 'Text colour'
  }

  /**
   * `style` must survive the block sanitizer, otherwise the colour is stripped
   * on the first save (Editor.js merges inline tool configs into the block's
   * base sanitize config).
   */
  static get sanitize() {
    return { span: { style: true } }
  }

  constructor({ api }: { api: API }) {
    this.api = api
  }

  render(): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.classList.add(this.api.styles.inlineToolButton, 'flow-ink-tool-button')
    button.textContent = 'A'
    button.title = 'Text colour'
    button.setAttribute('aria-label', 'Text colour')
    this.button = button
    return button
  }

  /**
   * Wrap the selection and open the palette on the span it created. Each list
   * item is its own editing host, so a tone applies to the current item.
   */
  surround(range: Range): void {
    if (!range || range.collapsed) return
    const multiCells = getMultiSelectedTableCells(range)
    if (multiCells !== null) {
      this.surroundMultiCells(multiCells)
      return
    }
    const spans: HTMLElement[] = []
    const part = range

    const anchor = window.getSelection()?.anchorNode ?? part.startContainer
    const existing = findInkSpan(anchor)
    const span = document.createElement('span')

    if (existing !== null) {
      // Recolour the whole run: move its content into a fresh span and replace
      // the old one, so changing a tone can never nest spans.
      stripInkSpans(existing)
      const contents = document.createDocumentFragment()
      while (existing.firstChild !== null) {
        contents.appendChild(existing.firstChild)
      }
      span.appendChild(contents)
      existing.replaceWith(span)
    } else {
      const contents = part.extractContents()
      // A selection that only partly covers a coloured run leaves the remainder
      // behind; the covered part must not keep a span inside the new one.
      stripInkSpans(contents)
      span.appendChild(contents)
      part.insertNode(span)
      const block = span.closest('.ce-block') ?? span.parentElement
      if (block !== null) pruneEmptyInkSpans(block)
    }

    this.api.selection.expandToTag(span)
    spans.push(span)
    if (spans.length > 0) this.openPicker(spans)
  }

  /** Wrap all text in every selected table cell, then open one shared palette. */
  private surroundMultiCells(cells: HTMLTableCellElement[]): void {
    const spans: HTMLElement[] = []
    for (const cell of cells) {
      stripInkSpans(cell)
      for (const node of collectCellTextNodes(cell)) {
        const span = document.createElement('span')
        node.parentNode?.insertBefore(span, node)
        span.appendChild(node)
        spans.push(span)
      }
      pruneEmptyInkSpans(cell)
    }
    if (spans.length > 0) this.openPicker(spans)
  }

  checkState(): boolean {
    const anchor = window.getSelection()?.anchorNode ?? null
    const coloured = anchor !== null && findInkSpan(anchor) !== null
    this.button?.classList.toggle(this.api.styles.inlineToolButtonActive, coloured)
    return coloured
  }

  /** The palette, anchored under every span the tone will be applied to. */
  private openPicker(spans: HTMLElement[]): void {
    this.closePicker()

    const picker = document.createElement('div')
    picker.className = PICKER_CLASS
    picker.setAttribute('role', 'menu')

    for (const tone of INK_TONES) {
      const option = document.createElement('button')
      option.type = 'button'
      option.classList.add(OPTION_CLASS)
      option.title = `Text colour: ${tone}`
      option.setAttribute('aria-label', `Text colour: ${tone}`)

      const swatch = document.createElement('span')
      swatch.className = 'flow-ink-picker-swatch'
      // Written as an attribute (rather than through the CSSOM) so the exact
      // token survives and the swatch reads the same variable the document does.
      swatch.setAttribute('style', `background: ${inkColorValue(tone)}`)
      option.appendChild(swatch)

      option.addEventListener('click', () => this.applyTone(spans, tone))
      picker.appendChild(option)
    }

    const reset = document.createElement('button')
    reset.type = 'button'
    reset.classList.add(OPTION_CLASS, 'flow-ink-picker-default')
    reset.textContent = 'Default'
    reset.title = 'Remove text colour'
    reset.addEventListener('click', () => {
      for (const span of spans) {
        if (span.isConnected) unwrapElement(span)
      }
      this.closePicker()
    })
    picker.appendChild(reset)

    document.body.appendChild(picker)
    this.picker = picker
    this.positionPicker(picker, spans)

    // Dismissing without choosing leaves the run uncoloured rather than applying
    // whatever tone happened to be first.
    document.addEventListener('pointerdown', this.dismissOnPointerDown, true)
    document.addEventListener('keydown', this.dismissOnKeyDown, true)
    window.addEventListener('scroll', this.dismiss, true)
    this.untrackPicker = trackInlinePicker(this.dismiss)
  }

  private applyTone(spans: HTMLElement[], tone: InkTone): void {
    for (const span of spans) {
      if (span.isConnected) span.setAttribute('style', inkStyleDeclaration(tone))
    }
    // Re-select the new span so the palette can be reopened on the same text.
    const only = spans.length === 1 ? spans[0] : null
    if (only !== null && only.isConnected) this.api.selection.expandToTag(only)
    this.closePicker()
  }

  private positionPicker(picker: HTMLElement, spans: HTMLElement[]): void {
    const rect = spans.reduce(
      (union, span) => {
        const next = span.getBoundingClientRect()
        return {
          top: Math.min(union.top, next.top),
          left: Math.min(union.left, next.left),
          bottom: Math.max(union.bottom, next.bottom),
        }
      },
      { top: Infinity, left: Infinity, bottom: -Infinity },
    )
    picker.style.position = 'fixed'
    picker.style.top = `${Math.round(rect.bottom + 6)}px`
    // Measured after insertion, then kept inside the viewport.
    const width = picker.getBoundingClientRect().width
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
    picker.style.left = `${Math.round(left)}px`
  }

  private readonly dismissOnPointerDown = (event: Event): void => {
    if (this.picker !== null && !this.picker.contains(event.target as Node)) {
      this.closePicker()
    }
  }

  private readonly dismissOnKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') this.closePicker()
  }

  private readonly dismiss = (): void => {
    this.closePicker()
  }

  private closePicker(): void {
    this.untrackPicker?.()
    this.untrackPicker = null
    this.picker?.remove()
    this.picker = null
    document.removeEventListener('pointerdown', this.dismissOnPointerDown, true)
    document.removeEventListener('keydown', this.dismissOnKeyDown, true)
    window.removeEventListener('scroll', this.dismiss, true)
  }
}
