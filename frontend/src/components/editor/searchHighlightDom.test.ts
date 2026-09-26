import { describe, expect, it, beforeEach } from 'vitest'

import { applySearchHighlight, clearSearchHighlight, SEARCH_MATCH_CLASS, SEARCH_MATCH_CURRENT_CLASS } from './searchHighlightDom'

function makeHolder(content: string): HTMLElement {
  const holder = document.createElement('div')
  holder.innerHTML = content
  document.body.appendChild(holder)
  return holder
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('applySearchHighlight', () => {
  it('returns 0 for a blank query', () => {
    const holder = makeHolder('<p>hello world</p>')
    expect(applySearchHighlight(holder, '  ', 0).count).toBe(0)
    expect(holder.querySelectorAll(`.${SEARCH_MATCH_CLASS}`)).toHaveLength(0)
  })

  it('wraps case-insensitive matches and counts them', () => {
    const holder = makeHolder('<p>Hello hello HELLO</p>')
    const { count } = applySearchHighlight(holder, 'hello', 0)
    expect(count).toBe(3)
    expect(holder.querySelectorAll(`.${SEARCH_MATCH_CLASS}`)).toHaveLength(3)
    // Text content is unchanged.
    expect(holder.textContent).toBe('Hello hello HELLO')
  })

  it('marks the current match by wrapping index', () => {
    const holder = makeHolder('<p>aa bb aa</p>')
    applySearchHighlight(holder, 'aa', 1)
    const current = holder.querySelector(`.${SEARCH_MATCH_CURRENT_CLASS}`)
    expect(current?.textContent).toBe('bb aa'.includes('aa') ? 'aa' : '')
  })

  it('matches spanning multiple occurrences in one text node', () => {
    const holder = makeHolder('<p>xyz xyz xyz</p>')
    const { count } = applySearchHighlight(holder, 'xyz', 0)
    expect(count).toBe(3)
  })

  it('clears previous highlights on a new pass', () => {
    const holder = makeHolder('<p>target here</p>')
    applySearchHighlight(holder, 'target', 0)
    applySearchHighlight(holder, 'here', 0)
    const spans = holder.querySelectorAll(`.${SEARCH_MATCH_CLASS}`)
    expect(spans).toHaveLength(1)
    expect(spans[0].textContent).toBe('here')
  })

  it('clearSearchHighlight restores plain text', () => {
    const holder = makeHolder('<p>find me</p>')
    applySearchHighlight(holder, 'find', 0)
    clearSearchHighlight(holder)
    expect(holder.querySelectorAll(`.${SEARCH_MATCH_CLASS}`)).toHaveLength(0)
    expect(holder.querySelector('p')?.innerHTML).toBe('find me')
  })

  it('does not highlight inside editor chrome (toolbox/toolbar)', () => {
    const holder = makeHolder('<p>real content</p><div class="ce-toolbar">content chrome</div>')
    applySearchHighlight(holder, 'content', 0)
    expect(holder.querySelectorAll(`.${SEARCH_MATCH_CLASS}`)).toHaveLength(1)
  })
})
