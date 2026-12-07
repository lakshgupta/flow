/**
 * Block-style shortcuts shared with Confluence Cloud and Docmost:
 *
 *   Ctrl/Cmd + Alt + 0        paragraph
 *   Ctrl/Cmd + Alt + 1/2/3    heading 1/2/3
 *   Ctrl/Cmd + Shift + 7       ordered list
 *   Ctrl/Cmd + Shift + 8       bullet list
 *   Ctrl/Cmd + Shift + 9       task list
 *   Ctrl/Cmd + Shift + B       quote (Docmost; Confluence uses Shift+9)
 *   Ctrl/Cmd + Alt + C         code block (Docmost)
 *
 * Heading 4–6 are deliberately absent: the markdown codecs cap at three
 * levels, so deeper headings round-trip as raw markdown instead of blocks.
 */

export type BlockStyleShortcut =
  | 'paragraph'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'ordered-list'
  | 'bullet-list'
  | 'check-list'
  | 'quote'
  | 'code'

type ShortcutEvent = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing'> & {
  code?: string
}

/** Digit or letter the chord names, read from the physical key when a layout
 *  would otherwise turn Shift+7 into `&` or Ctrl+Alt+C into `©`. */
function chordKey(event: ShortcutEvent): string {
  const code = event.code ?? ''
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code)
  if (digit !== null) return digit[1]
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter !== null) return letter[1].toLowerCase()
  return event.key.toLowerCase()
}

/** The style a keydown asks for, or null when it is not one of our chords. */
export function blockStyleShortcutFor(event: ShortcutEvent): BlockStyleShortcut | null {
  if (!(event.metaKey || event.ctrlKey) || event.isComposing === true) return null
  const key = chordKey(event)

  if (event.altKey && !event.shiftKey) {
    switch (key) {
      case '0':
        return 'paragraph'
      case '1':
        return 'h1'
      case '2':
        return 'h2'
      case '3':
        return 'h3'
      case 'c':
        return 'code'
      default:
        return null
    }
  }

  if (event.shiftKey && !event.altKey) {
    switch (key) {
      case '7':
        return 'ordered-list'
      case '8':
        return 'bullet-list'
      case '9':
        return 'check-list'
      case 'b':
        return 'quote'
      default:
        return null
    }
  }

  return null
}

/** Editor.js tool and data overrides for a style shortcut. */
export function blockStyleTarget(shortcut: BlockStyleShortcut, depth = 0): {
  type: string
  data: Record<string, unknown>
} {
  switch (shortcut) {
    case 'paragraph':
      return { type: 'paragraph', data: {} }
    case 'h1':
      return { type: 'header', data: { level: 1 } }
    case 'h2':
      return { type: 'header', data: { level: 2 } }
    case 'h3':
      return { type: 'header', data: { level: 3 } }
    case 'ordered-list':
      return { type: 'list-item', data: { marker: 'ordered', depth } }
    case 'bullet-list':
      return { type: 'list-item', data: { marker: 'bullet', depth } }
    case 'check-list':
      return { type: 'list-item', data: { marker: 'check', depth } }
    case 'quote':
      return { type: 'quote', data: { caption: '' } }
    case 'code':
      return { type: 'code', data: { lang: '' } }
  }
}
