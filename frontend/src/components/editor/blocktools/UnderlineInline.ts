/**
 * Underline inline tool.
 *
 * Toggles `<u>` around the selection. Used by table cells and body text alike.
 */

import type { API, InlineTool } from '@editorjs/editorjs'

import { unwrapElement } from '../../../lib/editorInkPalette'

const TAG = 'U'

export class UnderlineInline implements InlineTool {
  private api: API
  private button: HTMLElement | null = null

  static get isInline() {
    return true
  }

  static get title() {
    return 'Underline'
  }

  static get sanitize() {
    return { u: true }
  }

  constructor({ api }: { api: API }) {
    this.api = api
  }

  render(): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.classList.add(this.api.styles.inlineToolButton)
    button.innerHTML =
      '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M6 4v6a6 6 0 0 0 12 0V4"/><path d="M4 20h16"/></svg>'
    button.title = 'Underline'
    button.setAttribute('aria-label', 'Underline')
    this.button = button
    return button
  }

  surround(range: Range): void {
    if (!range || range.collapsed) return
    const existing = this.api.selection.findParentTag(TAG)
    if (existing) {
      unwrapElement(existing)
      return
    }
    const underline = document.createElement('u')
    underline.appendChild(range.extractContents())
    range.insertNode(underline)
    this.api.selection.expandToTag(underline)
  }

  checkState(): boolean {
    const underlined = this.api.selection.findParentTag(TAG) !== null
    this.button?.classList.toggle(this.api.styles.inlineToolButtonActive, underlined)
    return underlined
  }
}
