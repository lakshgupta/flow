/**
 * Strikethrough inline tool.
 *
 * Editor.js 2.x ships only bold/italic/link built in, and the community
 * strikethrough plugin (@sotaproject/strikethrough) has been unmaintained
 * since 2022 — so this is a minimal `<s>` wrapper matching the markdown
 * codec's `~~text~~` ↔ `<s>` mapping (see blockEditor/inlineMarkdown.ts).
 */

import type { API, InlineTool } from '@editorjs/editorjs'

import { applyPerItem } from '../../../lib/listSelection'

export class StrikeInline implements InlineTool {
  private api: API
  private button: HTMLElement | null = null
  private tag = 'S'

  static get isInline() {
    return true
  }

  static get title() {
    return 'Strikethrough'
  }

  constructor({ api }: { api: API }) {
    this.api = api
  }

  render(): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.classList.add(this.api.styles.inlineToolButton)
    button.innerHTML = '<s>S</s>'
    button.title = 'Strikethrough'
    this.button = button
    return button
  }

  /**
   * Toggle `<s>` per item, so a run of selected list items strikes through as a
   * whole (see `lib/listSelection`).
   */
  surround(range: Range): void {
    if (!range) return
    applyPerItem(range, (part) => {
      // Toggle: if the selection is already inside a <s>, unwrap it.
      const existing = this.api.selection.findParentTag(this.tag)
      if (existing) {
        this.api.selection.expandToTag(existing)
        const contents = part.extractContents()
        const nested = contents.querySelector?.('s')
        if (nested) {
          while (nested.firstChild) nested.parentNode?.insertBefore(nested.firstChild, nested)
          nested.remove()
        }
        part.insertNode(contents)
        return
      }
      const wrapper = document.createElement(this.tag)
      wrapper.appendChild(part.extractContents())
      part.insertNode(wrapper)
      this.api.selection.expandToTag(wrapper)
    })
  }

  checkState(): boolean {
    return this.api.selection.findParentTag(this.tag) !== null
  }
}
