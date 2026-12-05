/**
 * DOM-pass search highlighting for the Editor.js shell.
 *
 * Editor.js has no ProseMirror-style decoration API, so highlighting runs as
 * a post-render DOM pass: walk text nodes under the holder, wrap case-
 * insensitive matches in `<span class="flow-search-match">`, and mark the
 * `searchIndex`-th match with `-current`. The pass never mutates the document
 * model or fires onChange (it manipulates rendered DOM only, and
 * contenteditable syncs from the model on re-render anyway).
 *
 * Contract with the shell (RichTextEditor.tsx):
 *   - applySearchHighlight() runs on query/index/content-version changes.
 *   - clearSearchHighlight() runs before each pass and on query clear.
 *   - getSearchCount() reads the cached count from the last pass.
 */

/** CSS classes applied to wrapped matches (styles in styles/editor.css). */
export const SEARCH_MATCH_CLASS = 'flow-search-match'
export const SEARCH_MATCH_CURRENT_CLASS = 'flow-search-match-current'

/** Result of a highlight pass. */
export interface HighlightResult {
  count: number
}

/**
 * Apply highlighting for `query` over rendered content inside `holder`,
 * marking the match at `searchIndex` (0-based, wrapping) as current.
 * Returns the total match count (0 when the query is blank).
 */
export function applySearchHighlight(holder: HTMLElement, query: string, searchIndex: number): HighlightResult {
  clearSearchHighlight(holder)
  const trimmed = query.trim()
  if (trimmed === '') return { count: 0 }

  const needle = trimmed.toLowerCase()
  const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = (node as Text).parentElement
      // Skip our own highlights and non-rendered helper nodes.
      if (parent?.closest(`.${SEARCH_MATCH_CLASS}`)) return NodeFilter.FILTER_REJECT
      if (parent?.closest('.codex-editor__toolbox, .ce-toolbar, .ce-inline-toolbar')) return NodeFilter.FILTER_REJECT
      if ((node as Text).textContent?.toLowerCase().includes(needle)) return NodeFilter.FILTER_ACCEPT
      return NodeFilter.FILTER_REJECT
    },
  })

  const targets: Text[] = []
  let current = walker.nextNode()
  while (current) {
    targets.push(current as Text)
    current = walker.nextNode()
  }

  const matches: HTMLElement[] = []
  for (const textNode of targets) {
    highlightMatchesInNode(textNode, needle, matches)
  }

  // Mark the current match (wrapping index).
  if (matches.length > 0) {
    const currentMatch = matches[((searchIndex % matches.length) + matches.length) % matches.length]
    currentMatch.classList.add(SEARCH_MATCH_CURRENT_CLASS)
  }

  return { count: matches.length }
}

/**
 * Wrap every case-insensitive occurrence of `needle` inside `textNode`,
 * pushing the created highlight spans onto `matches`. Splitting a text node
 * yields a tail node that may contain further matches, so scanning continues
 * on the tail until exhausted.
 */
function highlightMatchesInNode(textNode: Text, needle: string, matches: HTMLElement[]): void {
  let node: Text | null = textNode
  while (node) {
    const value = node.textContent ?? ''
    const index = value.toLowerCase().indexOf(needle)
    if (index < 0) return

    // Split before the match so `matchNode` starts exactly at it.
    let matchNode: Text = node
    if (index > 0) {
      matchNode = node.splitText(index) as Text
    }
    // Split after the match; the tail keeps scanning.
    const tail = (matchNode.textContent ?? '').length > needle.length
      ? matchNode.splitText(needle.length)
      : null

    const span = document.createElement('span')
    span.className = SEARCH_MATCH_CLASS
    span.appendChild(document.createTextNode(matchNode.textContent ?? ''))
    matchNode.replaceWith(span)
    matches.push(span)

    node = tail
  }
}

/** Remove all highlight spans, restoring plain text nodes. */
export function clearSearchHighlight(holder: HTMLElement): void {
  for (const span of Array.from(holder.querySelectorAll(`.${SEARCH_MATCH_CLASS}`))) {
    const parent = span.parentNode
    if (!parent) continue
    while (span.firstChild) parent.insertBefore(span.firstChild, span)
    span.remove()
  }
  holder.normalize()
}
