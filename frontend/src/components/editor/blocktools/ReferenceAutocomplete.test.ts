import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { REFERENCE_AUTOCOMPLETE_DEBOUNCE_MS, ReferenceAutocomplete } from './ReferenceAutocomplete'
import type { ReferenceDocumentCandidate } from './ReferenceInline'

const CANDIDATES: ReferenceDocumentCandidate[] = [
  { id: 'design/note-1', title: 'Design note', graph: 'design' },
  { id: 'development/task-2', title: 'Implementation task', graph: 'development' },
]

function setup(search = vi.fn(async () => CANDIDATES)) {
  document.body.innerHTML = '<div id="holder"><div contenteditable="true">Some text</div></div>'
  const holder = document.getElementById('holder') as HTMLElement
  const editable = holder.firstElementChild as HTMLElement
  const autocomplete = new ReferenceAutocomplete(holder, { search })
  return { autocomplete, editable, holder, search }
}

function inputAtCaret(editable: HTMLElement, value: string, caret: number): Text {
  editable.replaceChildren(document.createTextNode(value))
  const text = editable.firstChild as Text
  const range = document.createRange()
  range.setStart(text, caret)
  range.collapse(true)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  editable.dispatchEvent(new Event('input', { bubbles: true }))
  return text
}

async function flushSearch() {
  await vi.advanceTimersByTimeAsync(REFERENCE_AUTOCOMPLETE_DEBOUNCE_MS)
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
  window.getSelection()?.removeAllRanges()
})

describe('ReferenceAutocomplete', () => {
  it('debounces rapid typing to the latest query', async () => {
    vi.useFakeTimers()
    const { autocomplete, editable, search } = setup()

    inputAtCaret(editable, '[[D', 3)
    await vi.advanceTimersByTimeAsync(REFERENCE_AUTOCOMPLETE_DEBOUNCE_MS / 2)
    inputAtCaret(editable, '[[De', 4)
    await vi.advanceTimersByTimeAsync(REFERENCE_AUTOCOMPLETE_DEBOUNCE_MS / 2)
    expect(search).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(REFERENCE_AUTOCOMPLETE_DEBOUNCE_MS / 2)
    await Promise.resolve()
    expect(search).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledWith('De', undefined)
    autocomplete.destroy()
  })

  it('cancels a pending query when the trigger is dismissed', async () => {
    vi.useFakeTimers()
    const { autocomplete, editable, search } = setup()
    inputAtCaret(editable, '[[pending', 9)
    inputAtCaret(editable, 'plain text', 10)

    await vi.advanceTimersByTimeAsync(REFERENCE_AUTOCOMPLETE_DEBOUNCE_MS)
    expect(search).not.toHaveBeenCalled()
    autocomplete.destroy()
  })

  it('cancels a pending query when the editor is destroyed', async () => {
    vi.useFakeTimers()
    const { autocomplete, editable, search } = setup()
    inputAtCaret(editable, '[[pending', 9)
    autocomplete.destroy()

    await vi.advanceTimersByTimeAsync(REFERENCE_AUTOCOMPLETE_DEBOUNCE_MS)
    expect(search).not.toHaveBeenCalled()
  })

  it('opens on `[[` and inserts a stable node-id reference after a result is chosen', async () => {
    const { autocomplete, editable, search } = setup()
    const text = inputAtCaret(editable, 'See [[Design', 12)
    await flushSearch()

    expect(search).toHaveBeenCalledWith('Design', undefined)
    const popup = document.querySelector('.flow-reference-autocomplete') as HTMLElement
    expect(popup.hidden).toBe(false)
    expect(popup.querySelectorAll('[role="option"]')).toHaveLength(2)

    ;(popup.querySelector('[role="option"]') as HTMLButtonElement).click()

    const anchor = editable.querySelector('a')
    expect(anchor?.textContent).toBe('Design note')
    expect(decodeURIComponent(anchor?.getAttribute('href') ?? '')).toBe(
      '#flow-reference?target=design/note-1&token=[[design/note-1]]&graph=design',
    )
    expect(editable.textContent).not.toContain('[[')
    expect(popup.hidden).toBe(true)
    expect(text.isConnected).toBe(true)
    autocomplete.destroy()
  })

  it('supports keyboard navigation and Enter to select', async () => {
    const { autocomplete, editable } = setup()
    inputAtCaret(editable, '[[task', 6)
    await flushSearch()
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))

    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    editable.dispatchEvent(enter)

    expect(enter.defaultPrevented).toBe(true)
    expect(editable.querySelector('a')?.textContent).toBe('Implementation task')
    autocomplete.destroy()
  })

  it('ignores tokens in links and escaped open brackets', () => {
    const { autocomplete, editable } = setup()
    editable.innerHTML = '<span>\\[[not a reference]]</span><a>[[linked]]</a>'
    const text = editable.querySelector('span')!.firstChild as Text
    const range = document.createRange()
    range.setStart(text, text.length)
    range.collapse(true)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    editable.dispatchEvent(new Event('input', { bubbles: true }))

    expect((document.querySelector('.flow-reference-autocomplete') as HTMLElement).hidden).toBe(true)
    autocomplete.destroy()
  })

  it('ignores a search response after the trigger is dismissed and destroys its popup', async () => {
    let resolveSearch: ((value: ReferenceDocumentCandidate[]) => void) | undefined
    const search = vi.fn(() => new Promise<ReferenceDocumentCandidate[]>((resolve) => { resolveSearch = resolve }))
    const { autocomplete, editable } = setup(search)
    inputAtCaret(editable, '[[Design', 8)
    await vi.advanceTimersByTimeAsync(REFERENCE_AUTOCOMPLETE_DEBOUNCE_MS)
    expect(search).toHaveBeenCalledTimes(1)

    inputAtCaret(editable, 'plain text', 10)
    resolveSearch?.(CANDIDATES)
    await flushSearch()
    expect(document.querySelectorAll('.flow-reference-autocomplete [role="option"]')).toHaveLength(0)

    autocomplete.destroy()
    expect(document.querySelector('.flow-reference-autocomplete')).toBeNull()
  })
})
