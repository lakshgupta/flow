import { describe, expect, it, vi } from 'vitest'

import {
  TITLE_DISABLED_EXPLANATION,
  TITLE_PLACEHOLDER,
  createTitleField,
} from './titleField'

function pressEnter(input: HTMLInputElement) {
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
}

function pressEscape(input: HTMLInputElement) {
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
}

function blur(input: HTMLInputElement) {
  input.dispatchEvent(new FocusEvent('blur'))
}

function editable(value: string, onCommit = vi.fn()): { input: HTMLInputElement; onCommit: typeof onCommit } {
  const field = createTitleField({ value, onCommit })
  return { input: field as HTMLInputElement, onCommit }
}

describe('createTitleField', () => {
  it('renders an input whose empty state is the grayed placeholder', () => {
    const { input } = editable('')
    expect(input.tagName).toBe('INPUT')
    expect(input.type).toBe('text')
    expect(input.placeholder).toBe(TITLE_PLACEHOLDER)
    expect(input.value).toBe('')
    expect(input.classList.contains('flow-diagram-title')).toBe(true)
  })

  it('shows a stored title', () => {
    const { input } = editable('Retry budget')
    expect(input.value).toBe('Retry budget')
  })

  it('commits a trimmed single-line title on Enter, exactly once', () => {
    const { input, onCommit } = editable('')
    input.value = '  Retry  budget  '
    pressEnter(input)
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith('Retry budget')
    expect(input.value).toBe('Retry budget')
  })

  it('collapses newlines and tabs before committing', () => {
    const { input, onCommit } = editable('')
    input.value = 'Retry\n\tbudget'
    pressEnter(input)
    expect(onCommit).toHaveBeenCalledWith('Retry budget')
  })

  it('does not commit an unchanged value on blur', () => {
    const { input, onCommit } = editable('Retry budget')
    blur(input)
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('commits a changed value on blur', () => {
    const { input, onCommit } = editable('Retry budget')
    input.value = 'Retry budget v2'
    blur(input)
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith('Retry budget v2')
  })

  it('restores the committed value on Escape and never commits it', () => {
    const { input, onCommit } = editable('Retry budget')
    input.value = 'half typed'
    pressEscape(input)
    expect(input.value).toBe('Retry budget')
    // The blur that follows Escape must not sneak the discarded edit in.
    blur(input)
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('lets a cleared title through as a removal', () => {
    const { input, onCommit } = editable('Retry budget')
    input.value = '   '
    pressEnter(input)
    expect(onCommit).toHaveBeenCalledWith('')
  })

  it('renders static text for readers and nothing when there is no title', () => {
    const withTitle = createTitleField({ value: 'Retry budget', readOnly: true, onCommit: vi.fn() })
    expect(withTitle.querySelector('input')).toBeNull()
    expect(withTitle.textContent).toBe('Retry budget')

    const withoutTitle = createTitleField({ value: '', readOnly: true, onCommit: vi.fn() })
    expect(withoutTitle.querySelector('input')).toBeNull()
    expect(withoutTitle.textContent).toBe('')
    expect(withoutTitle.classList.contains('flow-diagram-title--empty')).toBe(true)
  })

  it('disables the field and explains why when the block cannot store a title', () => {
    const field = createTitleField({ value: '', disabled: true, onCommit: vi.fn() }) as HTMLInputElement
    expect(field.disabled).toBe(true)
    expect(field.title).toBe(TITLE_DISABLED_EXPLANATION)
  })
})
