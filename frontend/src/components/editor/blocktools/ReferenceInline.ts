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

import { loadReferenceTargets } from '../../../lib/api'

import { trackInlinePicker } from './inlinePickerScope'

export interface ReferenceDocumentCandidate {
  id: string
  title: string
  graph: string
}

export interface ReferenceToolConfig {
  documents?: ReferenceDocumentCandidate[]
  graph?: string | (() => string | undefined)
  searchDocuments?: (query: string, graph?: string) => Promise<ReferenceDocumentCandidate[]>
}

export class ReferenceInline implements InlineTool {
  private api: API
  private button: HTMLElement | null = null
  private config: ReferenceToolConfig
  private searchGeneration = 0

  static get isInline() {
    return true
  }

  static get title() {
    return 'Flow reference'
  }

  static get sanitize() {
    return { a: { href: true } }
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
    const selectedText = wrapper.textContent ?? ''
    const picker = document.createElement('div')
    picker.classList.add('flow-reference-picker')

    const results = document.createElement('div')
    results.classList.add('flow-reference-picker-results')
    picker.appendChild(results)

    const renderOptions = (documents: ReferenceDocumentCandidate[]) => {
      results.replaceChildren()
      for (const doc of documents) {
        const option = document.createElement('button')
        option.type = 'button'
        option.classList.add('flow-reference-picker-option')
        option.textContent = doc.title || doc.id
        option.addEventListener('click', () => {
          closePicker()
          this.applyReference(wrapper, doc.id, doc.graph, doc.title || doc.id, selectedText)
        })
        results.appendChild(option)
      }
    }

    renderOptions(this.config.documents ?? [])

    const manual = document.createElement('input')
    manual.classList.add('flow-reference-picker-manual')
    manual.placeholder = 'Search nodes or enter an ID…'
    manual.setAttribute('aria-label', 'Search reference nodes or enter an ID')
    const searchDocuments = this.config.searchDocuments ?? (async (query: string, graph?: string) =>
      (await loadReferenceTargets(query, graph, 8)).map(({ id, title, graph: targetGraph }) => ({ id, title, graph: targetGraph }))
    )
    manual.addEventListener('input', () => {
      const query = manual.value.trim()
      const generation = ++this.searchGeneration
      if (query === '') {
        renderOptions(this.config.documents ?? [])
        return
      }
      const graph = typeof this.config.graph === 'function' ? this.config.graph() : this.config.graph
      void searchDocuments(query, graph)
        .then((documents) => {
          if (generation === this.searchGeneration && picker.isConnected) renderOptions(documents)
        })
        .catch(() => {
          if (generation === this.searchGeneration && picker.isConnected) renderOptions([])
        })
    })
    manual.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        const token = manual.value.trim()
        if (token !== '') {
          closePicker()
          this.applyReference(wrapper, token, '', token, selectedText)
        }
      }
    })
    picker.appendChild(manual)

    const bounds = wrapper.getBoundingClientRect()
    picker.style.position = 'fixed'
    picker.style.left = `${bounds.left}px`
    picker.style.top = `${Math.min(bounds.bottom + 4, window.innerHeight - 280)}px`
    document.body.appendChild(picker)
    manual.focus()

    // Clicking elsewhere dismisses the picker without applying a reference.
    const dismiss = (event?: MouseEvent) => {
      if (event !== undefined && picker.contains(event.target as Node)) return
      closePicker()
      if (wrapper.isConnected) {
        const contents = document.createDocumentFragment()
        while (wrapper.firstChild !== null) contents.appendChild(wrapper.firstChild)
        wrapper.replaceWith(contents)
      }
    }
    let untrack = (): void => {}
    const closePicker = () => {
      this.searchGeneration += 1
      untrack()
      picker.remove()
      document.removeEventListener('pointerdown', dismiss, true)
    }
    // Tracked so an editor destroyed while the picker is open still drops its
    // document listener.
    untrack = trackInlinePicker(dismiss)
    document.addEventListener('pointerdown', dismiss as (event: MouseEvent) => void, true)
  }

  /** Replace the wrapped content with a link carrying the stable node id token. */
  private applyReference(wrapper: HTMLElement, documentId: string, graph: string, title: string, selectedText: string): void {
    if (!wrapper.isConnected) return
    const params = new URLSearchParams({ target: documentId, token: `[[${documentId}]]` })
    if (graph.trim() !== '') params.set('graph', graph)
    const href = `#flow-reference?${params.toString()}`
    const anchor = document.createElement('a')
    anchor.setAttribute('href', href)
    anchor.textContent = selectedText || title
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
