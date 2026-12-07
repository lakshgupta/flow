import { loadReferenceTargets } from '../../../lib/api'

import type { ReferenceDocumentCandidate } from './ReferenceInline'
import { isTabKey } from './keyboard'

export type ReferenceCandidateSearch = (query: string, graph?: string) => Promise<ReferenceDocumentCandidate[]>

export const REFERENCE_AUTOCOMPLETE_DEBOUNCE_MS = 150

type OpenReference = {
  node: Text
  start: number
  end: number
  query: string
  trigger: string
}

/**
 * Adds wiki-reference type-ahead to Editor.js editing hosts. Typing `[[` opens
 * suggestions; choosing a node inserts a title-labelled link whose saved form
 * is `[[node-id]]`, which the backend resolves into a soft graph reference.
 */
export class ReferenceAutocomplete {
  private readonly holder: HTMLElement
  private readonly search: ReferenceCandidateSearch
  private readonly graph: () => string | undefined
  private readonly popup: HTMLDivElement
  private readonly results: HTMLDivElement
  private openReference: OpenReference | null = null
  private candidates: ReferenceDocumentCandidate[] = []
  private selectedIndex = 0
  private generation = 0
  private searchTimer: ReturnType<typeof setTimeout> | null = null

  constructor(holder: HTMLElement, options: {
    graph?: () => string | undefined
    search?: ReferenceCandidateSearch
  } = {}) {
    this.holder = holder
    this.graph = options.graph ?? (() => undefined)
    this.search = options.search ?? (async (query, graph) =>
      (await loadReferenceTargets(query, graph, 8)).map(({ id, title, graph: targetGraph }) => ({ id, title, graph: targetGraph }))
    )

    this.popup = document.createElement('div')
    this.popup.className = 'flow-reference-picker flow-reference-autocomplete'
    this.popup.style.position = 'fixed'
    this.popup.setAttribute('role', 'listbox')
    this.popup.hidden = true
    this.results = document.createElement('div')
    this.results.className = 'flow-reference-picker-results'
    this.popup.appendChild(this.results)
    document.body.appendChild(this.popup)

    holder.addEventListener('input', this.handleInput)
    holder.addEventListener('keydown', this.handleKeyDown)
    this.popup.addEventListener('pointerdown', this.preventFocusChange)
  }

  destroy(): void {
    this.cancelPendingSearch()
    this.generation += 1
    this.holder.removeEventListener('input', this.handleInput)
    this.holder.removeEventListener('keydown', this.handleKeyDown)
    this.popup.removeEventListener('pointerdown', this.preventFocusChange)
    this.popup.remove()
  }

  private readonly preventFocusChange = (event: PointerEvent): void => {
    // Keep the text caret in the editing host while the pointer selects a result.
    event.preventDefault()
  }

  private readonly handleInput = (): void => {
    const selection = window.getSelection()
    if (selection === null || selection.rangeCount === 0 || !selection.isCollapsed) {
      this.dismiss()
      return
    }

    const node = selection.anchorNode
    if (!(node instanceof Text) || !this.holder.contains(node) || node.parentElement?.closest('a, code, pre') !== null) {
      this.dismiss()
      return
    }

    const beforeCaret = node.data.slice(0, selection.anchorOffset)
    const match = /(^|[^\\])\[\[([^\[\]\n]*)$/.exec(beforeCaret)
    if (match === null) {
      this.dismiss()
      return
    }

    const query = match[2]
    const start = selection.anchorOffset - query.length - 2
    this.openReference = { node, start, end: selection.anchorOffset, query, trigger: beforeCaret.slice(start) }
    this.positionPopup(selection.getRangeAt(0))
    this.popup.hidden = false
    this.selectedIndex = 0

    this.cancelPendingSearch()
    const request = ++this.generation
    if (query.trim() === '') {
      this.candidates = []
      this.renderMessage('Type a node title or ID to search')
      return
    }

    this.renderMessage('Searching…')
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null
      void this.search(query, this.graph())
        .then((candidates) => {
          if (request !== this.generation || this.openReference?.query !== query) return
          this.candidates = candidates
          this.selectedIndex = 0
          this.renderCandidates()
        })
        .catch(() => {
          if (request !== this.generation) return
          this.candidates = []
          this.renderMessage('Could not search reference nodes')
        })
    }, REFERENCE_AUTOCOMPLETE_DEBOUNCE_MS)
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (this.popup.hidden) return
    if (event.key === 'Escape') {
      event.preventDefault()
      this.dismiss()
      return
    }
    if (isTabKey(event) || event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      this.dismiss()
      return
    }
    if (this.candidates.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const direction = event.key === 'ArrowDown' ? 1 : -1
      this.selectedIndex = (this.selectedIndex + direction + this.candidates.length) % this.candidates.length
      this.renderCandidates()
      return
    }
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault()
      this.insertCandidate(this.candidates[this.selectedIndex])
    }
  }

  private positionPopup(caret: Range): void {
    if (typeof caret.getBoundingClientRect !== 'function') return
    const bounds = caret.getBoundingClientRect()
    this.popup.style.left = `${Math.min(bounds.left, window.innerWidth - 300)}px`
    this.popup.style.top = `${Math.min(bounds.bottom + 4, window.innerHeight - 280)}px`
  }

  private renderMessage(message: string): void {
    this.results.replaceChildren()
    const status = document.createElement('div')
    status.className = 'flow-reference-picker-message'
    status.textContent = message
    this.results.appendChild(status)
  }

  private renderCandidates(): void {
    this.results.replaceChildren()
    if (this.candidates.length === 0) {
      this.renderMessage('No matching nodes')
      return
    }

    this.candidates.forEach((candidate, index) => {
      const option = document.createElement('button')
      option.type = 'button'
      option.className = 'flow-reference-picker-option'
      option.setAttribute('role', 'option')
      option.setAttribute('aria-selected', String(index === this.selectedIndex))
      option.textContent = candidate.title || candidate.id
      if (candidate.graph !== '') {
        option.title = `${candidate.graph} · ${candidate.id}`
      }
      option.addEventListener('click', () => this.insertCandidate(candidate))
      this.results.appendChild(option)
    })
  }

  private insertCandidate(candidate: ReferenceDocumentCandidate): void {
    const open = this.openReference
    if (open === null || !open.node.isConnected || open.node.data.slice(open.start, open.end) !== open.trigger) return

    const params = new URLSearchParams({ target: candidate.id, token: `[[${candidate.id}]]` })
    if (candidate.graph.trim() !== '') params.set('graph', candidate.graph)
    const anchor = document.createElement('a')
    anchor.setAttribute('href', `#flow-reference?${params.toString()}`)
    anchor.textContent = candidate.title || candidate.id

    const range = document.createRange()
    range.setStart(open.node, open.start)
    range.setEnd(open.node, open.end)
    range.deleteContents()
    range.insertNode(anchor)

    const selection = window.getSelection()
    if (selection !== null) {
      range.setStartAfter(anchor)
      range.collapse(true)
      selection.removeAllRanges()
      selection.addRange(range)
    }

    const editable = anchor.closest('[contenteditable="true"], [contenteditable=""]')
    editable?.dispatchEvent(new Event('input', { bubbles: true }))
    this.dismiss()
  }

  private cancelPendingSearch(): void {
    if (this.searchTimer === null) return
    clearTimeout(this.searchTimer)
    this.searchTimer = null
  }

  private dismiss(): void {
    this.cancelPendingSearch()
    this.generation += 1
    this.openReference = null
    this.candidates = []
    this.popup.hidden = true
  }
}
