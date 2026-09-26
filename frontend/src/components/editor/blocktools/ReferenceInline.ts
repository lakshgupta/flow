/**
 * Flow reference inline tool.
 *
 * Wraps the selected text in a Flow wiki-style reference link — an ordinary
 * markdown link with a `#flow-reference?target=…&graph=…&token=…` href that
 * the editor shell's click handler and the markdown codec both understand.
 *
 * Present a small in-DOM picker fed by `config.documents` (id/title/graph
 * triples the shell supplies from the workspace index). Selection is applied
 * around the caret/selection as `<a href="#flow-reference?…">selected text</a>`.
 * A manual token entry covers targets not present in the candidate list.
 */

import type { API, InlineTool } from '@editorjs/editorjs'

export interface ReferenceDocumentCandidate {
  id: string
  title: string
  graph: string
}

export interface ReferenceToolConfig {
  documents?: ReferenceDocumentCandidate[]
}

export class ReferenceInline implements InlineTool {
  private api: API
  private button: HTMLElement | null = null
  private config: ReferenceToolConfig

  static get isInline() {
    return true
  }

  static get title() {
    return 'Flow reference'
  }

  constructor({ api, config }: { api: API; config?: ReferenceToolConfig }) {
    this.api = api
    this.config = config ?? {}
  }

  render(): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.classList.add(this.api.styles.inlineToolButton)
    button.textContent = '[[ ]]'
    button.title = 'Link to another document'
    this.button = button
    return button
  }

  surround(range: Range): void {
    if (!range) return
    const selectedText = range.extractContents()
    const wrapper = document.createElement('span')
    wrapper.appendChild(selectedText)
    range.insertNode(wrapper)
    this.openPicker(wrapper)
  }

  /** Open the document picker anchored to the wrapped element. */
  private openPicker(wrapper: HTMLElement): void {
    const picker = document.createElement('div')
    picker.classList.add('flow-reference-picker')

    const documents = this.config.documents ?? []
    for (const doc of documents) {
      const option = document.createElement('button')
      option.type = 'button'
      option.classList.add('flow-reference-picker-option')
      option.textContent = doc.title || doc.id
      option.addEventListener('click', () => {
        this.applyReference(wrapper, doc.id, doc.graph, doc.title || doc.id)
        picker.remove()
      })
      picker.appendChild(option)
    }

    const manual = document.createElement('input')
    manual.classList.add('flow-reference-picker-manual')
    manual.placeholder = 'Document id…'
    manual.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        const token = manual.value.trim()
        if (token !== '') {
          this.applyReference(wrapper, token, '', token)
          picker.remove()
        }
      }
    })
    picker.appendChild(manual)

    wrapper.appendChild(picker)
    manual.focus()

    // Clicking elsewhere dismisses the picker without applying a reference.
    const dismiss = (event: MouseEvent) => {
      if (!picker.contains(event.target as Node)) {
        picker.remove()
        document.removeEventListener('pointerdown', dismiss, true)
      }
    }
    document.addEventListener('pointerdown', dismiss, true)
  }

  /** Replace the wrapped content with the reference link. */
  private applyReference(wrapper: HTMLElement, documentId: string, graph: string, token: string): void {
    const href = `#flow-reference?target=${encodeURIComponent(documentId)}&graph=${encodeURIComponent(graph)}&token=${encodeURIComponent(token)}`
    const anchor = document.createElement('a')
    anchor.setAttribute('href', href)
    anchor.textContent = wrapper.textContent ?? token
    wrapper.replaceWith(anchor)
    // Notify the editor the block content changed (drives onChange → autosave).
    this.api.selection.expandToTag(anchor)
  }

  checkState(): boolean {
    const selectionText = window.getSelection()?.toString() ?? ''
    void selectionText
    return false
  }
}
