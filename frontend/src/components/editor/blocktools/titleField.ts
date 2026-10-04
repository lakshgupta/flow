/**
 * Inline title field shared by the diagram blocks.
 *
 * The field is the title's affordance and its display at once: empty it reads
 * as a grayed "Add title" placeholder, and a committed title is the text it
 * shows. Commits are explicit (Enter, or a blur that changed something) so a
 * half-typed title never reaches the document, and Escape always restores the
 * committed value instead of committing.
 */

export const TITLE_PLACEHOLDER = 'Add title'

/** Shown when a block cannot store a title until its content parses again. */
export const TITLE_DISABLED_EXPLANATION =
  'This block cannot store a title until its content parses again.'

export type TitleFieldOptions = {
  /** The stored title, or an empty string when the block has none. */
  value: string
  readOnly?: boolean
  disabled?: boolean
  onCommit: (title: string) => void
}

/** A title is stored as a single line, so any whitespace collapses to one. */
function normalizeTitle(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/**
 * Build the title control for a diagram block. Readers get static text (and
 * nothing at all when there is no title); editors get the input.
 */
export function createTitleField({
  value,
  readOnly,
  disabled,
  onCommit,
}: TitleFieldOptions): HTMLElement {
  const committed = normalizeTitle(value)

  if (readOnly === true) {
    const staticTitle = document.createElement('div')
    staticTitle.classList.add('flow-diagram-title', 'flow-diagram-title--static')
    staticTitle.textContent = committed
    if (committed === '') staticTitle.classList.add('flow-diagram-title--empty')
    return staticTitle
  }

  const input = document.createElement('input')
  input.type = 'text'
  input.classList.add('flow-diagram-title')
  input.placeholder = TITLE_PLACEHOLDER
  input.value = committed
  input.spellcheck = false
  input.setAttribute('aria-label', 'Diagram title')
  if (disabled === true) {
    input.disabled = true
    input.title = TITLE_DISABLED_EXPLANATION
  }

  let lastCommitted = committed
  const commit = () => {
    const next = normalizeTitle(input.value)
    if (next === lastCommitted) return
    lastCommitted = next
    // Reflect the normalized value back so the field never shows whitespace
    // the document did not accept.
    input.value = next
    onCommit(next)
  }

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      commit()
      input.blur()
      return
    }
    if (event.key === 'Escape') {
      // Restore rather than commit, and keep the key from reaching the editor
      // surfaces that also close on Escape.
      event.stopPropagation()
      input.value = lastCommitted
      input.blur()
    }
  })
  input.addEventListener('blur', commit)

  return input
}
