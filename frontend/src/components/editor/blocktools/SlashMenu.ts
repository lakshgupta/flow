/**
 * Slash-command menu for the block editor.
 *
 * Typing `/` at the start of an empty paragraph opens a small command list
 * anchored under that block. The list filters as the writer keeps typing
 * (`/table`, `/date`, `/h2`), supports arrow keys + Enter, and inserts the
 * chosen value or block into the document.
 *
 * Date commands write an explicit calendar entry — a `#flow-date` link whose
 * text is the date (`2026-12-05`) plus the wall-clock time when it has one.
 * Only those links become calendar entries (`lib/dateEntries`), so a date that
 * merely appears in prose stays prose. The link renders as a chip and opens the
 * calendar at that day when clicked.
 *
 * Block commands are declared here and carried out by the host through
 * `onInsertBlock` / `onInsertImage`: the menu knows what to offer, the editor
 * owns the block API.
 *
 * The menu owns no React state: it is a DOM overlay attached to the Editor.js
 * holder the same way `ReferenceAutocomplete` is, which keeps it working in the
 * centre pane, thread panels, and the right rail without prop plumbing.
 */
import {
  buildDateEntryHref,
  dateEntryLabel,
  toISODateString,
} from '../../../lib/dateEntries'

export type SlashCommandId =
  | 'text'
  | 'heading-1'
  | 'heading-2'
  | 'heading-3'
  | 'bullet-list'
  | 'ordered-list'
  | 'checklist'
  | 'toggle-list'
  | 'quote'
  | 'table'
  | 'divider'
  | 'code'
  | 'mermaid'
  | 'excalidraw'
  | 'image'
  | 'date'
  | 'datetime'
  | 'pick-date'

type SlashCommandValue = {
  date: string
  /** Local wall-clock time (`HH:mm`), or null for a date-only entry. */
  time: string | null
}

type SlashCommand = {
  id: SlashCommandId
  label: string
  /** Preview of the value the command writes, derived from the clock. */
  build?: (now: Date) => SlashCommandValue
  /** Static preview for commands that do not insert a clock value. */
  hint?: string
  /** Secondary line describing how to use the inserted block. */
  description?: string
  /** Extra words that should match the command while filtering. */
  keywords?: readonly string[]
  /** Hands the block to the host's calendar picker instead of inserting. */
  pickDate?: boolean
  /** Block to insert in place of the empty paragraph. */
  block?: { type: string; data: Record<string, unknown> }
  /** Asks the host for a file, which becomes an image block. */
  image?: boolean
}

/** Take the key away from the page: no default action, no other listener. */
function claim(event: KeyboardEvent): void {
  event.preventDefault()
  event.stopImmediatePropagation()
}

export function formatClock(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}

/** Commands offered by the slash menu, in display order. */
export const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    id: 'text',
    label: 'Text',
    hint: 'Paragraph',
    keywords: ['paragraph', 'plain'],
  },
  {
    id: 'heading-1',
    label: 'Heading 1',
    hint: '#',
    keywords: ['h1', 'title'],
    block: { type: 'header', data: { text: '', level: 1 } },
  },
  {
    id: 'heading-2',
    label: 'Heading 2',
    hint: '##',
    keywords: ['h2', 'subtitle'],
    block: { type: 'header', data: { text: '', level: 2 } },
  },
  {
    id: 'heading-3',
    label: 'Heading 3',
    hint: '###',
    keywords: ['h3'],
    block: { type: 'header', data: { text: '', level: 3 } },
  },
  {
    id: 'bullet-list',
    label: 'Bullet list',
    hint: '-',
    description: 'Tab / Shift+Tab: indent / outdent',
    keywords: ['unordered', 'ul', 'list'],
    block: {
      type: 'list-item',
      data: { marker: 'bullet', depth: 0, content: '' },
    },
  },
  {
    id: 'ordered-list',
    label: 'Ordered list',
    hint: '1.',
    description: 'Tab / Shift+Tab: indent / outdent',
    keywords: ['numbered', 'ol', 'list'],
    block: {
      type: 'list-item',
      data: { marker: 'ordered', depth: 0, content: '' },
    },
  },
  {
    id: 'checklist',
    label: 'Checklist',
    hint: '[]',
    description: 'Tab / Shift+Tab: indent / outdent',
    keywords: ['todo', 'task', 'checkbox', 'list'],
    block: {
      type: 'list-item',
      data: { marker: 'check', depth: 0, content: '', checked: false },
    },
  },
  {
    id: 'toggle-list',
    label: 'Toggle list',
    hint: '▸',
    description: 'Tab / Shift+Tab: indent / outdent',
    keywords: ['collapse', 'fold', 'details', 'disclosure'],
    block: {
      type: 'list-item',
      data: { marker: 'toggle', depth: 0, content: '', collapsed: false },
    },
  },
  {
    id: 'quote',
    label: 'Quote',
    hint: '>',
    keywords: ['blockquote', 'citation'],
    block: { type: 'quote', data: { text: '' } },
  },
  {
    id: 'table',
    label: 'Table',
    hint: '3 × 3',
    keywords: ['grid', 'columns', 'rows'],
    block: {
      type: 'table',
      data: {
        content: [
          ['', '', ''],
          ['', '', ''],
          ['', '', ''],
        ],
      },
    },
  },
  {
    id: 'divider',
    label: 'Divider',
    hint: '---',
    keywords: ['hr', 'rule', 'separator', 'line'],
    block: { type: 'delimiter', data: {} },
  },
  {
    id: 'code',
    label: 'Code',
    hint: '</>',
    keywords: ['snippet', 'fence'],
    block: { type: 'code', data: { code: '', lang: '' } },
  },
  {
    id: 'mermaid',
    label: 'Mermaid diagram',
    hint: 'Diagram',
    keywords: ['chart', 'graph', 'flowchart'],
    block: { type: 'mermaid', data: { code: '', lang: 'mermaid' } },
  },
  {
    id: 'excalidraw',
    label: 'Excalidraw drawing',
    hint: 'Drawing',
    keywords: ['sketch', 'draw', 'diagram'],
    block: { type: 'excalidraw', data: { code: '', lang: 'excalidraw' } },
  },
  {
    id: 'image',
    label: 'Image',
    hint: 'Upload',
    keywords: ['photo', 'picture', 'file'],
    image: true,
  },
  {
    id: 'date',
    label: 'Date',
    hint: 'Today',
    keywords: ['calendar', 'entry'],
    build: (now) => ({ date: toISODateString(now), time: null }),
  },
  {
    id: 'datetime',
    label: 'Date and time',
    hint: 'Now',
    keywords: ['calendar', 'entry', 'clock'],
    build: (now) => ({ date: toISODateString(now), time: formatClock(now) }),
  },
  {
    id: 'pick-date',
    label: 'Pick date…',
    hint: 'From the calendar',
    keywords: ['calendar', 'choose', 'entry'],
    pickDate: true,
  },
]

export type SlashMenuOptions = {
  /** Clock used by the date commands (tests pass a fixed one). */
  now?: () => Date
  /** Called after a command inserted content, so the host can react. */
  onInsert?: (command: SlashCommandId) => void
  /** Opens the host's date picker for the block that asked for a date. */
  onRequestDate?: (target: HTMLElement) => void
  /** Replaces the empty paragraph with the command's block. */
  onInsertBlock?: (block: { type: string; data: Record<string, unknown> }, target: HTMLElement) => void
  /** Asks the host to pick an image file for that block. */
  onInsertImage?: (target: HTMLElement) => void
}

export class SlashMenu {
  private readonly holder: HTMLElement
  private readonly now: () => Date
  private readonly onInsert?: (command: SlashCommandId) => void
  private readonly onRequestDate?: (target: HTMLElement) => void
  private readonly onInsertBlock?: SlashMenuOptions['onInsertBlock']
  private readonly onInsertImage?: (target: HTMLElement) => void
  private menu: HTMLElement | null = null
  private items: HTMLButtonElement[] = []
  private visibleCommands: readonly SlashCommand[] = SLASH_COMMANDS
  private activeIndex = 0
  private query = ''
  private target: HTMLElement | null = null

  constructor(holder: HTMLElement, options: SlashMenuOptions = {}) {
    this.holder = holder
    this.now = options.now ?? (() => new Date())
    this.onInsert = options.onInsert
    this.onRequestDate = options.onRequestDate
    this.onInsertBlock = options.onInsertBlock
    this.onInsertImage = options.onInsertImage
    // Document capture: the menu must claim the typed keys before Editor.js
    // turns them into block content or shortcuts, and it has to keep working
    // if focus drifts off the block while the list is open.
    document.addEventListener('keydown', this.handleKeyDown, true)
    document.addEventListener('pointerdown', this.handleDocumentPointerDown, true)
    window.addEventListener('scroll', this.handleViewportChange, true)
    window.addEventListener('resize', this.handleViewportChange)
  }

  destroy(): void {
    this.close()
    document.removeEventListener('keydown', this.handleKeyDown, true)
    document.removeEventListener('pointerdown', this.handleDocumentPointerDown, true)
    window.removeEventListener('scroll', this.handleViewportChange, true)
    window.removeEventListener('resize', this.handleViewportChange)
  }

  /** True while the command list is on screen (used by tests). */
  get isOpen(): boolean {
    return this.menu !== null
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (this.menu === null) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) {
        return
      }
      const target = event.target
      if (!(target instanceof Node) || !this.holder.contains(target)) {
        return
      }
      const paragraph = this.caretParagraph()
      if (paragraph === null || (paragraph.textContent ?? '').trim() !== '') {
        return
      }
      claim(event)
      this.open(paragraph)
      return
    }

    if (event.isComposing) {
      return
    }

    switch (event.key) {
      case 'Escape':
        claim(event)
        this.close()
        return
      case 'ArrowDown':
        claim(event)
        this.moveActive(1)
        return
      case 'ArrowUp':
        claim(event)
        this.moveActive(-1)
        return
      case 'Tab':
        claim(event)
        this.moveActive(1)
        return
      case 'Enter':
        // The menu owns Enter: without stopping the event here, Editor.js also
        // splits the block and the inserted entry lands in a discarded block.
        claim(event)
        this.insertActive()
        return
      case 'Backspace':
        claim(event)
        if (this.query === '') {
          this.close()
          return
        }
        this.query = this.query.slice(0, -1)
        this.render()
        return
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'Home':
      case 'End':
        this.close()
        return
      default:
        break
    }

    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      claim(event)
      this.query += event.key
      this.render()
    }
  }

  private readonly handleDocumentPointerDown = (event: PointerEvent): void => {
    const target = event.target
    if (this.menu !== null && target instanceof Node && this.menu.contains(target)) {
      return
    }
    this.close()
  }

  private readonly handleViewportChange = (): void => {
    this.close()
  }

  private readonly caretParagraph = (): HTMLElement | null => {
    const selection = window.getSelection()
    if (selection === null || selection.rangeCount === 0) return null
    if (!selection.getRangeAt(0).collapsed) return null
    const node = selection.anchorNode
    const element = node === null
      ? null
      : node instanceof HTMLElement
        ? node
        : node.parentElement
    const paragraph = element?.closest<HTMLElement>('.ce-paragraph') ?? null
    if (paragraph === null || !this.holder.contains(paragraph)) {
      return null
    }
    // jsdom has no `isContentEditable`, so the attribute is the other half of
    // the same check.
    if (!paragraph.isContentEditable && paragraph.getAttribute('contenteditable') !== 'true') {
      return null
    }
    return paragraph
  }

  private open(paragraph: HTMLElement): void {
    this.close()
    this.target = paragraph
    this.query = ''
    this.activeIndex = 0

    const menu = document.createElement('div')
    menu.className = 'rich-editor-slash-menu'
    menu.setAttribute('role', 'listbox')
    menu.setAttribute('aria-label', 'Slash commands')
    document.body.appendChild(menu)
    this.menu = menu
    this.render()
  }

  private close(): void {
    this.menu?.remove()
    this.menu = null
    this.items = []
    this.target = null
    this.query = ''
    this.activeIndex = 0
    this.visibleCommands = SLASH_COMMANDS
  }

  private render(): void {
    const menu = this.menu
    if (menu === null) return

    for (const child of Array.from(menu.children)) child.remove()

    const heading = document.createElement('p')
    heading.className = 'rich-editor-slash-menu-title'
    heading.textContent = 'Insert'
    menu.appendChild(heading)

    const needle = this.query.trim().toLowerCase()
    this.visibleCommands = SLASH_COMMANDS.filter((command) => {
      if (needle === '') return true
      if (command.label.toLowerCase().includes(needle) || command.id.includes(needle)) return true
      return (command.keywords ?? []).some((keyword) => keyword.includes(needle))
    })
    this.activeIndex = Math.min(this.activeIndex, Math.max(0, this.visibleCommands.length - 1))
    this.items = []

    if (this.visibleCommands.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'rich-editor-slash-menu-empty'
      empty.textContent = 'No matching insert'
      menu.appendChild(empty)
      this.position()
      return
    }

    const now = this.now()
    this.visibleCommands.forEach((command, index) => {
      const value = command.build?.(now)
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'rich-editor-slash-item'
      button.setAttribute('role', 'option')
      button.setAttribute('aria-selected', index === this.activeIndex ? 'true' : 'false')
      button.dataset.command = command.id
      button.dataset.active = index === this.activeIndex ? 'true' : 'false'

      const label = document.createElement('span')
      label.className = 'rich-editor-slash-item-label'
      label.textContent = command.label

      const hint = document.createElement('span')
      hint.className = 'rich-editor-slash-item-hint'
      hint.textContent = value === undefined
        ? (command.hint ?? '')
        : dateEntryLabel(value.date, value.time)

      if (command.description === undefined) {
        button.append(label, hint)
      } else {
        const description = document.createElement('span')
        description.className = 'rich-editor-slash-item-description'
        description.textContent = command.description
        const text = document.createElement('span')
        text.className = 'rich-editor-slash-item-text'
        text.append(label, description)
        button.append(text, hint)
      }
      // Keep the caret (and the paragraph focus) where it is.
      button.addEventListener('mousedown', (event) => event.preventDefault())
      button.addEventListener('click', () => this.select(command))
      menu.appendChild(button)
      this.items.push(button)
    })

    this.position()
  }

  private position(): void {
    const menu = this.menu
    const paragraph = this.target
    if (menu === null || paragraph === null) return
    const anchor = paragraph.getBoundingClientRect()
    const box = menu.getBoundingClientRect()
    const margin = 8
    const gap = 6
    const below = anchor.bottom + gap
    const top = below + box.height <= window.innerHeight - margin
      ? below
      : Math.max(margin, anchor.top - box.height - gap)
    const left = Math.min(
      Math.max(margin, anchor.left),
      Math.max(margin, window.innerWidth - box.width - margin),
    )
    menu.style.top = `${Math.round(top)}px`
    menu.style.left = `${Math.round(left)}px`
  }

  private moveActive(delta: number): void {
    if (this.visibleCommands.length === 0) return
    this.activeIndex = (this.activeIndex + delta + this.visibleCommands.length) % this.visibleCommands.length
    this.items.forEach((item, index) => {
      const active = index === this.activeIndex
      item.dataset.active = active ? 'true' : 'false'
      item.setAttribute('aria-selected', active ? 'true' : 'false')
    })
  }

  private insertActive(): void {
    const command = this.visibleCommands[this.activeIndex]
    if (command === undefined) return
    this.select(command)
  }

  private select(command: SlashCommand): void {
    const paragraph = this.target
    if (command.pickDate === true) {
      this.close()
      if (paragraph !== null && paragraph.isConnected) this.onRequestDate?.(paragraph)
      return
    }
    if (command.image === true) {
      this.close()
      if (paragraph !== null && paragraph.isConnected) this.onInsertImage?.(paragraph)
      return
    }
    if (command.block !== undefined) {
      const block = command.block
      this.close()
      // Command data is a module-level template shared by every insertion, and
      // some tools keep the object they are given (and mutate it, e.g. a list's
      // style). Hand each insertion its own copy so one block can never seed the
      // next one.
      if (paragraph !== null && paragraph.isConnected) {
        this.onInsertBlock?.({ type: block.type, data: cloneBlockData(block.data) }, paragraph)
      }
      return
    }
    if (command.build === undefined) {
      // "Text" keeps the paragraph that is already there.
      this.close()
      return
    }
    this.insert(command, paragraph)
  }

  private insert(command: SlashCommand, target: HTMLElement | null): void {
    const now = this.now()
    this.close()
    if (target === null || !target.isConnected || command.build === undefined) return

    const value = command.build(now)
    writeDatedEntry(target, value.date, value.time)
    this.onInsert?.(command.id)
  }
}

/**
 * Deep copy of JSON-shaped block data. `/` menu commands own one template
 * object per command, so handing it to a tool directly lets that tool's edits
 * leak into the next block inserted from the same command.
 */
function cloneBlockData(data: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(data)) as Record<string, unknown>
}

/**
 * Write an explicit calendar entry into a paragraph the way typing would: a
 * `#flow-date` link whose text is the visible date (and time). The link form is
 * what the calendar reads, and what makes the entry a clickable chip.
 */
export function writeDatedEntry(paragraph: HTMLElement, date: string, time: string | null = null): void {
  paragraph.textContent = ''
  const anchor = document.createElement('a')
  anchor.setAttribute('href', buildDateEntryHref(date, time))
  anchor.textContent = dateEntryLabel(date, time)
  paragraph.appendChild(anchor)
  // Editor.js persists block data from DOM mutations; the input event is what
  // its own handlers observe, so the insertion is saved like typed content.
  paragraph.dispatchEvent(new Event('input', { bubbles: true }))

  paragraph.focus({ preventScroll: true })
  const selection = window.getSelection()
  if (selection !== null) {
    const range = document.createRange()
    range.selectNodeContents(paragraph)
    range.collapse(false)
    selection.removeAllRanges()
    selection.addRange(range)
  }
}
