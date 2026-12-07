/**
 * Markdown-as-you-type shortcuts, following Confluence and Docmost: a marker
 * typed at the start of an otherwise empty paragraph turns into the matching
 * block when the writer presses Space.
 *
 * Detection is pure and separate from the editor so the rules are testable:
 * the caller checks the paragraph holds nothing but the marker and the caret
 * sits at its end, then swaps the block.
 */

/** Block a markdown marker turns into. */
export type MarkdownShortcut =
  | { type: 'header'; level: 1 | 2 | 3 }
  | { type: 'list-item'; marker: 'bullet' | 'ordered' | 'check' | 'toggle' }
  | { type: 'quote' }
  | { type: 'code' }
  | { type: 'delimiter' }

const SHORTCUTS: ReadonlyArray<{ pattern: RegExp; shortcut: MarkdownShortcut }> = [
  { pattern: /^#{1}$/, shortcut: { type: 'header', level: 1 } },
  { pattern: /^#{2}$/, shortcut: { type: 'header', level: 2 } },
  { pattern: /^#{3}$/, shortcut: { type: 'header', level: 3 } },
  { pattern: /^[-*]$/, shortcut: { type: 'list-item', marker: 'bullet' } },
  { pattern: /^1\.$/, shortcut: { type: 'list-item', marker: 'ordered' } },
  { pattern: /^\[\s?\]$/, shortcut: { type: 'list-item', marker: 'check' } },
  { pattern: /^>>$/, shortcut: { type: 'list-item', marker: 'toggle' } },
  { pattern: /^>$/, shortcut: { type: 'quote' } },
  { pattern: /^```$/, shortcut: { type: 'code' } },
  { pattern: /^---$/, shortcut: { type: 'delimiter' } },
]

/** The block `line` should become, or null when it is not a marker line. */
export function markdownShortcutFor(line: string): MarkdownShortcut | null {
  const text = line.trimEnd()
  for (const { pattern, shortcut } of SHORTCUTS) {
    if (pattern.test(text)) return shortcut
  }
  return null
}

/** Tool data for the block a shortcut creates. */
export function markdownShortcutData(shortcut: MarkdownShortcut): {
  type: string
  data: Record<string, unknown>
} {
  switch (shortcut.type) {
    case 'header':
      return { type: 'header', data: { text: '', level: shortcut.level } }
    case 'list-item':
      return { type: 'list-item', data: { marker: shortcut.marker, depth: 0, content: '' } }
    case 'quote':
      return { type: 'quote', data: { text: '', caption: '' } }
    case 'code':
      return { type: 'code', data: { code: '', lang: '' } }
    case 'delimiter':
      return { type: 'delimiter', data: {} }
  }
}
