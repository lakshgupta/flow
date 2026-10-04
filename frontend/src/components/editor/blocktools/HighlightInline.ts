/**
 * Highlight inline tool.
 *
 * Toggles `<mark>` around the selection. Highlight is a plain boolean mark —
 * unlike text colour it carries no palette state — and matches the markdown
 * codec's raw-`<mark>` passthrough (see `blockEditor/inlineMarkdown.ts`).
 *
 * The static `sanitize` is what keeps the tag: Editor.js merges every enabled
 * inline tool's config into the block's base sanitize config, so without it the
 * `<mark>` would be unwrapped the first time the block is saved.
 */

import type { API, InlineTool } from '@editorjs/editorjs'

import { unwrapElement } from '../../../lib/editorInkPalette'
import { applyPerItem } from '../../../lib/listSelection'

const TAG = 'MARK'

/**
 * A marker pen, not a letter. The button used to read `H`, which sat next to the
 * text-style button's `H2`/`H3` in the same toolbar and read as a second
 * heading control; a marker matches the "highlight vs text colour" pair the way
 * document editors draw it (`A` with a colour bar for text colour).
 *
 * Lucide's `highlighter`, inlined as a string because an inline tool renders raw
 * DOM rather than React.
 */
const GLYPH =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="m9 11-6 6v3h9l3-3"/>' +
  '<path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>' +
  '</svg>'

export class HighlightInline implements InlineTool {
  private api: API
  private button: HTMLElement | null = null

  static get isInline() {
    return true
  }

  static get title() {
    return 'Highlight'
  }

  static get sanitize() {
    return { mark: true }
  }

  constructor({ api }: { api: API }) {
    this.api = api
  }

  render(): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.classList.add(this.api.styles.inlineToolButton, 'flow-highlight-tool-button')
    button.innerHTML = GLYPH
    button.title = 'Highlight'
    button.setAttribute('aria-label', 'Highlight')
    this.button = button
    return button
  }

  /**
   * Toggle `<mark>` per item, so a run of selected list items highlights as a
   * whole instead of losing every item but the first (see `lib/listSelection`).
   */
  surround(range: Range): void {
    if (!range || range.collapsed) return

    applyPerItem(range, (part) => {
      // Toggle: a second activation on already highlighted text removes the mark.
      const existing = this.api.selection.findParentTag(TAG)
      if (existing) {
        unwrapElement(existing)
        return
      }

      const mark = document.createElement('mark')
      mark.appendChild(part.extractContents())
      part.insertNode(mark)
      this.api.selection.expandToTag(mark)
    })
  }

  checkState(): boolean {
    // Editor.js leaves the active styling to the tool (it exposes the class name
    // for exactly this), so the button reflects the mark under the caret.
    const highlighted = this.api.selection.findParentTag(TAG) !== null
    this.button?.classList.toggle(this.api.styles.inlineToolButtonActive, highlighted)
    return highlighted
  }
}
