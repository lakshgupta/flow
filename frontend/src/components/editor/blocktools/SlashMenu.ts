/**
 * Slash-command menu for the block editor.
 *
 * Typing `/` at the start of an empty block — a paragraph or a list item
 * (bullet, ordered, checklist, toggle, at any depth) — opens a small command
 * list anchored under that block. The list filters as the writer keeps typing
 * (`/table`, `/date`, `/h2`), supports arrow keys + Enter, scrolls when it is
 * taller than the viewport, and inserts the chosen value or block into the
 * document.
 *
 * In a block that already has text, `/` still opens the menu but offers only
 * the calendar commands (Date, Date and time, Pick date…). Those insert their
 * entry link at the saved caret position, so a date can sit between words
 * without replacing the block text. Block commands stay limited to an empty
 * block, because they replace the block the writer is in.
 *
 * The commands mirror the per-block `+` toolbox in `editorTools.ts`, plus the
 * heading levels, the list markers and the calendar entries: a block the `+`
 * menu can add must also be reachable by typing `/`.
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
import { isTabKey } from './keyboard'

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
  | 'math'
  | 'mermaid'
  | 'excalidraw'
  | 'image'
  | 'attachment'
  | 'pdf'
  | 'command'
  | 'date'
  | 'datetime'
  | 'pick-date'

export type SlashSectionId = 'basic' | 'lists' | 'media' | 'diagrams' | 'calendar'

/**
 * Section headings the menu groups its commands under, in display order. The
 * menu is long enough to need them: without headings, Mermaid, Excalidraw and
 * the rest of the block tools read as one undifferentiated list.
 */
export const SLASH_SECTIONS: ReadonlyArray<{ id: SlashSectionId; title: string }> = [
  { id: 'basic', title: 'Basic blocks' },
  { id: 'lists', title: 'Lists' },
  { id: 'media', title: 'Media & embeds' },
  { id: 'diagrams', title: 'Diagrams' },
  { id: 'calendar', title: 'Calendar' },
]

/**
 * True when `query` begins any word of the section's title (or its id).
 *
 * Word starts, not substrings: `/dia` reaches the Diagrams section, while a
 * fragment from the middle of a word (`/asic`) does not quietly match every
 * section that happens to contain it.
 */
function sectionMatchesQuery(
  section: { id: SlashSectionId; title: string },
  query: string,
): boolean {
  if (query === '') return false
  const words = `${section.title} ${section.id}`.toLowerCase().split(/[^a-z]+/)
  return words.some((word) => word !== '' && word.startsWith(query))
}

type SlashCommandValue = {
  date: string
  /** Local wall-clock time (`HH:mm`), or null for a date-only entry. */
  time: string | null
}

type SlashCommand = {
  id: SlashCommandId
  /** Group the command is listed under; see SLASH_SECTIONS. */
  section: SlashSectionId
  label: string
  /** Preview of the value the command writes, derived from the clock. */
  build?: (now: Date) => SlashCommandValue
  /** Static preview for commands that do not insert a clock value. */
  hint?: string
  /** Secondary line describing how to use the inserted block. */
  description?: string
  /** Extra words that should match the command while filtering. */
  keywords?: readonly string[]
  /** Allowed when `/` is typed inside a block that already has text. */
  inline?: boolean
  /** Hands the block to the host's calendar picker instead of inserting. */
  pickDate?: boolean
  /** Block to insert in place of the empty block. */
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

/**
 * Commands offered by the slash menu, in display order. Commands are listed by
 * section (matching SLASH_SECTIONS) so the rendered order and the keyboard order
 * stay the same list.
 */
export const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    id: 'text',
    section: 'basic',
    label: 'Text',
    hint: 'Paragraph',
    keywords: ['paragraph', 'plain'],
  },
  {
    id: 'heading-1',
    section: 'basic',
    label: 'Heading 1',
    hint: '#',
    keywords: ['h1', 'title'],
    block: { type: 'header', data: { text: '', level: 1 } },
  },
  {
    id: 'heading-2',
    section: 'basic',
    label: 'Heading 2',
    hint: '##',
    keywords: ['h2', 'subtitle'],
    block: { type: 'header', data: { text: '', level: 2 } },
  },
  {
    id: 'heading-3',
    section: 'basic',
    label: 'Heading 3',
    hint: '###',
    keywords: ['h3'],
    block: { type: 'header', data: { text: '', level: 3 } },
  },
  {
    id: 'quote',
    section: 'basic',
    label: 'Quote',
    hint: '>',
    keywords: ['blockquote', 'citation'],
    block: { type: 'quote', data: { text: '' } },
  },
  {
    id: 'table',
    section: 'basic',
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
    section: 'basic',
    label: 'Divider',
    hint: '---',
    keywords: ['hr', 'rule', 'separator', 'line'],
    block: { type: 'delimiter', data: {} },
  },
  {
    id: 'code',
    section: 'basic',
    label: 'Code',
    hint: '</>',
    keywords: ['snippet', 'fence'],
    block: { type: 'code', data: { code: '', lang: '' } },
  },
  {
    id: 'math',
    section: 'basic',
    label: 'Math',
    hint: 'KaTeX',
    keywords: ['katex', 'latex', 'equation', 'formula'],
    block: { type: 'math', data: { code: '', lang: 'math' } },
  },
  {
    id: 'bullet-list',
    section: 'lists',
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
    section: 'lists',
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
    section: 'lists',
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
    section: 'lists',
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
    id: 'image',
    section: 'media',
    label: 'Image',
    hint: 'Upload',
    keywords: ['photo', 'picture', 'file'],
    image: true,
  },
  {
    id: 'attachment',
    section: 'media',
    label: 'Attachment',
    hint: 'Upload',
    keywords: ['attach', 'attaches', 'file', 'upload', 'document'],
    block: { type: 'attachment', data: {} },
  },
  {
    id: 'pdf',
    section: 'media',
    label: 'PDF',
    hint: 'Reader',
    keywords: ['document', 'embed'],
    block: { type: 'pdf', data: { url: '', name: '' } },
  },
  {
    id: 'command',
    section: 'media',
    label: 'Command',
    hint: 'Taskfile',
    keywords: ['task', 'run', 'taskfile', 'terminal'],
    block: { type: 'command', data: { documentId: '' } },
  },
  {
    id: 'mermaid',
    section: 'diagrams',
    label: 'Mermaid diagram',
    hint: 'Diagram',
    keywords: ['chart', 'graph', 'flowchart'],
    block: { type: 'mermaid', data: { code: '', lang: 'mermaid' } },
  },
  {
    id: 'excalidraw',
    section: 'diagrams',
    label: 'Excalidraw drawing',
    hint: 'Drawing',
    keywords: ['sketch', 'draw', 'diagram'],
    block: { type: 'excalidraw', data: { code: '', lang: 'excalidraw' } },
  },
  {
    id: 'date',
    section: 'calendar',
    label: 'Date',
    hint: 'Today',
    keywords: ['calendar', 'entry'],
    inline: true,
    build: (now) => ({ date: toISODateString(now), time: null }),
  },
  {
    id: 'datetime',
    section: 'calendar',
    label: 'Date and time',
    hint: 'Now',
    keywords: ['calendar', 'entry', 'clock'],
    inline: true,
    build: (now) => ({ date: toISODateString(now), time: formatClock(now) }),
  },
  {
    id: 'pick-date',
    section: 'calendar',
    label: 'Pick date…',
    hint: 'From the calendar',
    keywords: ['calendar', 'choose', 'entry'],
    inline: true,
    pickDate: true,
  },
]

export type SlashMenuOptions = {
  /** Clock used by the date commands (tests pass a fixed one). */
  now?: () => Date
  /** Called after a command inserted content, so the host can react. */
  onInsert?: (command: SlashCommandId) => void
  /** Opens the host's date picker for the block that asked for a date. */
  onRequestDate?: (target: HTMLElement, range?: Range | null) => void
  /** Replaces the empty block (paragraph or list item) with the command's block. */
  onInsertBlock?: (block: { type: string; data: Record<string, unknown> }, target: HTMLElement) => void
  /** Asks the host to pick an image file for that block. */
  onInsertImage?: (target: HTMLElement) => void
}

export class SlashMenu {
  private readonly holder: HTMLElement
  private readonly now: () => Date
  private readonly onInsert?: (command: SlashCommandId) => void
  private readonly onRequestDate?: (target: HTMLElement, range?: Range | null) => void
  private readonly onInsertBlock?: SlashMenuOptions['onInsertBlock']
  private readonly onInsertImage?: (target: HTMLElement) => void
  private menu: HTMLElement | null = null
  private items: HTMLButtonElement[] = []
  private visibleCommands: readonly SlashCommand[] = SLASH_COMMANDS
  private activeIndex = 0
  private query = ''
  private target: HTMLElement | null = null
  private inlineOnly = false
  private savedRange: Range | null = null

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
    window.addEventListener('scroll', this.handleScroll, true)
    window.addEventListener('resize', this.handleResize)
  }

  destroy(): void {
    this.close()
    document.removeEventListener('keydown', this.handleKeyDown, true)
    document.removeEventListener('pointerdown', this.handleDocumentPointerDown, true)
    window.removeEventListener('scroll', this.handleScroll, true)
    window.removeEventListener('resize', this.handleResize)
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
      const textBlock = this.caretTextBlock()
      if (textBlock === null) {
        return
      }
      const selection = window.getSelection()
      const range = selection !== null && selection.rangeCount > 0
        ? selection.getRangeAt(0).cloneRange()
        : null
      const inlineOnly = (textBlock.textContent ?? '').trim() !== ''
      claim(event)
      this.open(textBlock, range, inlineOnly)
      return
    }

    if (event.isComposing) {
      return
    }

    // Tab (including Shift+Tab as ISO_Left_Tab on Linux) steps the list.
    if (isTabKey(event)) {
      claim(event)
      this.moveActive(event.shiftKey ? -1 : 1)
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

  /**
   * Scrolling the page moves the anchor out from under the list, so the menu
   * closes. Scrolling *inside* the list is how the writer reaches the entries
   * below the fold (Mermaid, Excalidraw, …), so that scroll is not a reason to
   * dismiss it — with a capture listener on `window` the two arrive here as the
   * same event type, and only the target tells them apart.
   */
  private readonly handleScroll = (event: Event): void => {
    const target = event.target
    if (this.menu !== null && target instanceof Node && this.menu.contains(target)) {
      return
    }
    this.close()
  }

  private readonly handleResize = (): void => {
    this.close()
  }

  /**
   * The editable text box holding the caret: a paragraph, or a list item's text
   * (bullet, ordered, checklist, toggle) at any nesting depth.
   */
  private readonly caretTextBlock = (): HTMLElement | null => {
    const selection = window.getSelection()
    if (selection === null || selection.rangeCount === 0) return null
    if (!selection.getRangeAt(0).collapsed) return null
    const node = selection.anchorNode
    const element = node === null
      ? null
      : node instanceof HTMLElement
        ? node
        : node.parentElement
    const textBlock = element?.closest<HTMLElement>('.ce-paragraph, .flow-list-item-text, .flow-table-cell') ?? null
    if (textBlock === null || !this.holder.contains(textBlock)) {
      return null
    }
    // jsdom has no `isContentEditable`, so the attribute is the other half of
    // the same check.
    if (!textBlock.isContentEditable && textBlock.getAttribute('contenteditable') !== 'true') {
      return null
    }
    return textBlock
  }

  private open(textBlock: HTMLElement, range: Range | null, inlineOnly: boolean): void {
    this.close()
    this.target = textBlock
    this.inlineOnly = inlineOnly
    this.savedRange = range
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
    this.inlineOnly = false
    this.savedRange = null
    this.query = ''
    this.activeIndex = 0
    this.visibleCommands = SLASH_COMMANDS
  }

  private render(): void {
    const menu = this.menu
    if (menu === null) return

    for (const child of Array.from(menu.children)) child.remove()

    const needle = this.query.trim().toLowerCase()
    const commands = this.inlineOnly
      ? SLASH_COMMANDS.filter((command) => command.inline === true)
      : SLASH_COMMANDS
    // Naming a section (`/media`, `/lists`, `/dia`) offers that whole section,
    // so the writer does not have to know what a block is called to find it.
    const matchedSectionIds = new Set(
      SLASH_SECTIONS.filter((section) => sectionMatchesQuery(section, needle)).map((section) => section.id),
    )
    this.visibleCommands = commands.filter((command) => {
      if (needle === '') return true
      if (matchedSectionIds.has(command.section)) return true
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
    // Sections are emitted in SLASH_SECTIONS order and hold the commands in
    // SLASH_COMMANDS order, so the rows read top-to-bottom in the same order the
    // arrow keys walk them. A query drops the sections it has no match in.
    for (const section of SLASH_SECTIONS) {
      const entries = this.visibleCommands
        .map((command, index) => ({ command, index }))
        .filter((entry) => entry.command.section === section.id)
      if (entries.length === 0) continue

      const group = document.createElement('div')
      group.className = 'rich-editor-slash-menu-section'
      group.dataset.section = section.id
      group.setAttribute('role', 'group')
      group.setAttribute('aria-label', section.title)

      const heading = document.createElement('p')
      heading.className = 'rich-editor-slash-menu-title'
      heading.textContent = section.title
      group.appendChild(heading)

      for (const entry of entries) group.appendChild(this.createItem(entry.command, entry.index, now))
      menu.appendChild(group)
    }

    this.position()
    this.revealActive()
  }

  /** One row; `index` is its position in `visibleCommands`, not on screen. */
  private createItem(command: SlashCommand, index: number, now: Date): HTMLButtonElement {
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
    // Keep the caret (and the block's focus) where it is.
    button.addEventListener('mousedown', (event) => event.preventDefault())
    button.addEventListener('click', () => this.select(command))
    this.items[index] = button
    return button
  }

  private position(): void {
    const menu = this.menu
    const textBlock = this.target
    if (menu === null || textBlock === null) return
    const anchor = textBlock.getBoundingClientRect()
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
    this.revealActive()
  }

  /**
   * Keep the highlighted row on screen: the list is often taller than its
   * capped height, and arrowing onto a hidden row used to look like the menu
   * skipped the command entirely. jsdom has no layout, hence the guard.
   */
  private revealActive(): void {
    this.items[this.activeIndex]?.scrollIntoView?.({ block: 'nearest' })
  }

  private insertActive(): void {
    const command = this.visibleCommands[this.activeIndex]
    if (command === undefined) return
    this.select(command)
  }

  private select(command: SlashCommand): void {
    const textBlock = this.target
    const range = this.inlineOnly ? this.savedRange : null
    if (command.pickDate === true) {
      this.close()
      if (textBlock !== null && textBlock.isConnected) {
        if (range !== null) this.onRequestDate?.(textBlock, range)
        else this.onRequestDate?.(textBlock)
      }
      return
    }
    if (command.image === true) {
      this.close()
      if (textBlock !== null && textBlock.isConnected) this.onInsertImage?.(textBlock)
      return
    }
    if (command.block !== undefined) {
      const block = command.block
      this.close()
      // Command data is a module-level template shared by every insertion, and
      // some tools keep the object they are given (and mutate it, e.g. a list's
      // style). Hand each insertion its own copy so one block can never seed the
      // next one.
      if (textBlock !== null && textBlock.isConnected) {
        this.onInsertBlock?.({ type: block.type, data: cloneBlockData(block.data) }, textBlock)
      }
      return
    }
    if (command.build === undefined) {
      // "Text" keeps the paragraph that is already there.
      this.close()
      return
    }
    this.insert(command, textBlock, range)
  }

  private insert(command: SlashCommand, target: HTMLElement | null, range: Range | null): void {
    const now = this.now()
    this.close()
    if (target === null || !target.isConnected || command.build === undefined) return

    const value = command.build(now)
    writeDatedEntry(target, value.date, value.time, range)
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
export function writeDatedEntry(
  textBlock: HTMLElement,
  date: string,
  time: string | null = null,
  range: Range | null = null,
): void {
  const anchor = document.createElement('a')
  anchor.setAttribute('href', buildDateEntryHref(date, time))
  anchor.textContent = dateEntryLabel(date, time)

  const inline = range !== null && textBlock.contains(range.commonAncestorContainer)
  if (inline && range !== null) {
    // Keep the text on both sides of the caret and place the chip between them.
    range.deleteContents()
    range.insertNode(anchor)
    range.setStartAfter(anchor)
    range.collapse(true)
  } else if (range === null) {
    textBlock.textContent = ''
    textBlock.appendChild(anchor)
  } else {
    // A saved range can go stale if the block changed while the menu was open.
    // Append instead of deleting text the writer already had.
    textBlock.appendChild(anchor)
  }
  // Editor.js persists block data from DOM mutations; the input event is what
  // its own handlers observe (paragraphs and list items both listen for it), so
  // the insertion is saved like typed content.
  textBlock.dispatchEvent(new Event('input', { bubbles: true }))

  textBlock.focus({ preventScroll: true })
  const selection = window.getSelection()
  if (selection !== null) {
    selection.removeAllRanges()
    if (inline && range !== null) {
      selection.addRange(range)
    } else {
      const caret = document.createRange()
      caret.selectNodeContents(textBlock)
      caret.collapse(false)
      selection.addRange(caret)
    }
  }
}
