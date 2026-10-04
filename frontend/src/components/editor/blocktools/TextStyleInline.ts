/**
 * "Text style" inline tool — the editor's single block-style control.
 *
 * Sets the *writing style* of the block the caret is in: paragraph, heading
 * levels 1-3 (the set markdown round-trips; both codecs cap ATX headings at
 * level 3, see docs/architecture.md), list, or quote. Editor.js converts through
 * the two tools' `conversionConfig`, which carries the content field — and
 * therefore the inline marks — across the swap.
 *
 * This is the *only* block-style control in the selection toolbar. Editor.js's
 * own inline **Convert to** dropdown offered a partial overlap (heading →
 * list/quote/paragraph) and is deliberately not reachable any more: the heading
 * tool takes the global inline toolbar list instead of an explicit array, and
 * Editor.js only prepends that dropdown to a per-block array (see the `header`
 * entry in `editorTools.ts`). Everything it offered is offered here, so a block
 * has one menu that changes its style.
 *
 * Blocks it cannot convert (code, table, embeds…) hide the button outright
 * rather than showing a dead ¶ in the middle of a live toolbar.
 *
 * The target block is read when the menu opens, from the current block index:
 * the menu is a body-level popover, so by the time an entry is clicked the
 * selection (and with it `getCurrentBlockIndex`) no longer points at the block
 * being edited.
 */

import type { API, BlockAPI, BlockToolData, InlineTool } from '@editorjs/editorjs'

/** A style the menu can apply. */
export type TextStyleKey = 'paragraph' | 'h1' | 'h2' | 'h3' | 'list' | 'quote'

/**
 * Any style the button can *report* as the block's current one. Legacy block
 * JSON can hold headings 4-6, which have no entry in the menu (nothing can
 * produce them) but still need a label on the button.
 */
export type BlockStyleKey = TextStyleKey | 'h4' | 'h5' | 'h6'

type TextStyleOption = {
  key: TextStyleKey
  /** Button/menu glyph, matching what the slash menu calls the same style. */
  label: string
  title: string
  /** Editor.js tool the block is converted to. */
  type: string
  level?: number
}

/** The control's name, shown in the tooltip and as the menu's title. */
const TITLE = 'Text style'

/** The button's label when there is no block to describe. */
const DEFAULT_LABEL = '¶'

/** Gap between the selection and the menu, and its clearance from the window. */
const MENU_GAP = 6
const VIEWPORT_MARGIN = 8

/** Offered conversions, in menu order. Paragraph first, matching the toolbox. */
const TEXT_STYLES: TextStyleOption[] = [
  { key: 'paragraph', label: '¶', title: 'Paragraph', type: 'paragraph' },
  { key: 'h1', label: 'H1', title: 'Heading 1', type: 'header', level: 1 },
  { key: 'h2', label: 'H2', title: 'Heading 2', type: 'header', level: 2 },
  { key: 'h3', label: 'H3', title: 'Heading 3', type: 'header', level: 3 },
  { key: 'list', label: '•', title: 'List', type: 'nested-list' },
  { key: 'quote', label: '“', title: 'Quote', type: 'quote' },
]

/** Button label per current style, including the levels the menu cannot apply. */
const STYLE_LABELS: Record<BlockStyleKey, string> = {
  paragraph: '¶',
  h1: 'H1',
  h2: 'H2',
  h3: 'H3',
  h4: 'H4',
  h5: 'H5',
  h6: 'H6',
  list: '•',
  quote: '“',
}

const HEADING_KEYS: BlockStyleKey[] = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']

/** Block tool name → the style it currently holds. */
const BLOCK_STYLE: Record<string, BlockStyleKey> = {
  paragraph: 'paragraph',
  'nested-list': 'list',
  quote: 'quote',
}

/**
 * The style of a block the control may convert, or null for every other tool
 * (code, table, embed…, which have no text style) and when there is no block.
 *
 * The heading level comes from the rendered tag — the header tool builds its
 * element as `h<level>` and swaps it on a level change, so the DOM is the
 * authoritative, synchronous source.
 */
export function textStyleOf(block: BlockAPI | null): BlockStyleKey | null {
  if (block === null) return null
  const named = BLOCK_STYLE[block.name]
  if (named !== undefined) return named
  if (block.name !== 'header') return null
  const tag = block.holder.querySelector('h1, h2, h3, h4, h5, h6')?.tagName.toLowerCase()
  return HEADING_KEYS.find((key) => key === tag) ?? null
}

function optionFor(key: TextStyleKey): TextStyleOption {
  const option = TEXT_STYLES.find((candidate) => candidate.key === key)
  if (option === undefined) throw new Error(`unknown text style: ${key}`)
  return option
}

/**
 * The inline HTML a block exports, read from its saved data.
 *
 * A paragraph, a heading and a quote export their own `text`. The nested list
 * exports its items' `content`, joined the way the list tool joins them
 * (`content`, a space, then its children — trailing space included, which is
 * what its own `conversionConfig` produces). Mirroring the join is what keeps a
 * whole list's inline marks when it is converted into another block; the unit
 * suite pins the result against the list tool's own export.
 */
function contentHTML(blockName: string, data: BlockToolData): string | null {
  if (blockName === 'nested-list') return joinListContent(data['items'])
  const text = data['text']
  return typeof text === 'string' ? text : null
}

function joinListContent(items: unknown): string {
  if (!Array.isArray(items)) return ''
  return items
    .map((item) => {
      const entry = (item ?? {}) as { content?: unknown; items?: unknown }
      const content = typeof entry.content === 'string' ? entry.content : ''
      return `${content} ${joinListContent(entry.items)}`
    })
    .join('')
}

/**
 * The conversion overrides: the block's content placed in the *target's* data
 * field, plus the heading level when the target is a heading. The field shapes
 * are the ones the target tools' own `conversionConfig.import` builds, so the
 * override changes nothing but the content itself.
 *
 * The override is what carries the marks. Editor.js converts by sanitizing the
 * exported *string* with the target tool's `sanitizeConfig`, and for these tools
 * that config is keyed by data field (`{ text: {…} }`, `{ items: {…} }`) rather
 * than by tag name — so every inline tag it finds no rule for is unwrapped, and
 * the run's `<mark>` / colour span would be dropped by the conversion itself.
 * Editor.js applies the overrides after that pass (`BlockManager.convert` ends
 * in `Object.assign(data, overrides)`), so the marks survive.
 */
function conversionOverrides(
  block: BlockAPI,
  style: TextStyleOption,
  data: BlockToolData,
): BlockToolData {
  const html = contentHTML(block.name, data)
  if (style.type === 'nested-list') {
    return { items: [{ content: html ?? '', items: [] }] }
  }
  const overrides: BlockToolData = {}
  if (html !== null) overrides['text'] = html
  if (style.level !== undefined) overrides['level'] = style.level
  return overrides
}

export class TextStyleInline implements InlineTool {
  private api: API
  private button: HTMLButtonElement | null = null
  private menu: HTMLElement | null = null

  static get isInline() {
    return true
  }

  static get title() {
    return TITLE
  }

  constructor({ api }: { api: API }) {
    this.api = api
  }

  render(): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.classList.add(this.api.styles.inlineToolButton, 'flow-text-style-button')

    // The current style plus a caret: the style is the useful signal, the caret
    // is what says "this opens a menu" rather than acting at once.
    const label = document.createElement('span')
    label.className = 'flow-text-style-label'
    label.textContent = DEFAULT_LABEL
    button.appendChild(label)

    const caret = document.createElement('span')
    caret.className = 'flow-text-style-caret'
    caret.setAttribute('aria-hidden', 'true')
    caret.textContent = '▾'
    button.appendChild(caret)

    button.title = TITLE
    button.setAttribute('aria-label', TITLE)
    this.button = button
    return button
  }

  surround(): void {
    const block = this.currentBlock()
    if (block === null || textStyleOf(block) === null) return
    this.openMenu(block)
  }

  /**
   * Editor.js calls this every time the toolbar opens (and after an activation),
   * on a freshly built tool instance, so the glyph, the disabled state and the
   * active state all reflect the block the caret is in.
   */
  checkState(): boolean {
    const style = textStyleOf(this.currentBlock())
    if (this.button !== null) {
      const label = this.button.querySelector<HTMLElement>('.flow-text-style-label')
      if (label !== null) label.textContent = style === null ? DEFAULT_LABEL : STYLE_LABELS[style]
      this.setVisible(style !== null)
    }
    // Active for anything the menu would mark as current: the block has a style
    // of its own rather than being plain body text.
    const styled = style !== null && style !== 'paragraph'
    this.button?.classList.toggle(this.api.styles.inlineToolButtonActive, styled)
    return styled
  }

  /**
   * Show or hide the whole toolbar item, not just the button: Editor.js's
   * popover wraps every inline tool in its own item element, so hiding only the
   * button would leave an empty slot in the row.
   *
   * That item is built *after* the tool is rendered and checked, so on any given
   * open there may be nothing to hide yet — the last step re-applies once the
   * toolbar has finished opening. Editor.js re-checks on every open, so a stale
   * flag cannot leak into the next block.
   */
  private setVisible(visible: boolean): void {
    const apply = (): void => {
      if (this.button === null) return
      const item = this.button.closest<HTMLElement>('[data-item-name]')
      if (item !== null) item.hidden = !visible
    }
    apply()
    if (!visible) window.setTimeout(apply, 0)
  }

  /** The block the caret is in, or null when nothing is focused or read-only. */
  private currentBlock(): BlockAPI | null {
    const index = this.api.blocks.getCurrentBlockIndex()
    if (index < 0) return null
    return this.api.blocks.getBlockByIndex(index) ?? null
  }

  private openMenu(block: BlockAPI): void {
    this.closeMenu()

    const current = textStyleOf(block)
    const menu = document.createElement('div')
    menu.className = 'flow-turn-into'
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', TITLE)

    // The menu names itself, so the control's job is legible without hovering a
    // tooltip.
    const heading = document.createElement('div')
    heading.className = 'flow-turn-into-title'
    heading.textContent = TITLE
    heading.setAttribute('role', 'presentation')
    menu.appendChild(heading)

    for (const style of TEXT_STYLES) {
      const option = document.createElement('button')
      option.type = 'button'
      option.classList.add('flow-turn-into-option')
      option.dataset.style = style.key
      option.title = style.title
      option.setAttribute('aria-label', style.title)

      const label = document.createElement('span')
      label.className = 'flow-turn-into-option-label'
      label.textContent = style.label
      option.appendChild(label)

      const title = document.createElement('span')
      title.className = 'flow-turn-into-option-title'
      title.textContent = style.title
      option.appendChild(title)

      if (style.key === current) {
        option.classList.add('flow-turn-into-option-current')
        option.setAttribute('aria-current', 'true')
      }

      option.addEventListener('click', () => this.applyStyle(block, style))
      menu.appendChild(option)
    }

    document.body.appendChild(menu)
    this.menu = menu
    this.positionMenu(menu, block)

    // Dismissing without choosing leaves the block as it was.
    document.addEventListener('pointerdown', this.dismissOnPointerDown, true)
    document.addEventListener('keydown', this.dismissOnKeyDown, true)
    window.addEventListener('scroll', this.dismiss, true)
    window.addEventListener('resize', this.dismiss)
  }

  /** Convert the captured block, or do nothing when its style was re-picked. */
  private applyStyle(block: BlockAPI, style: TextStyleOption): void {
    const unchanged = textStyleOf(block) === style.key
    this.closeMenu()
    if (unchanged) return
    void this.convert(block, style)
  }

  private async convert(block: BlockAPI, style: TextStyleOption): Promise<void> {
    try {
      const saved = await block.save()
      const data: BlockToolData = saved?.data ?? {}
      await this.api.blocks.convert(block.id, style.type, conversionOverrides(block, style, data))
    } catch (error) {
      // The menu only offers paragraph/heading/list/quote, all of which declare
      // a full conversionConfig, so this guards against a future tool losing
      // its config rather than a path a user can reach.
      console.error('[flow] turn into failed', { block: block.id, style: style.key, error })
    }
  }

  private positionMenu(menu: HTMLElement, block: BlockAPI): void {
    const rect = this.selectionRect() ?? block.holder.getBoundingClientRect()
    menu.style.position = 'fixed'
    // Measured after insertion, then kept inside the viewport. The menu lists
    // six styles, so near the bottom of the window it opens upwards rather than
    // running off the edge.
    const box = menu.getBoundingClientRect()
    const below = rect.bottom + MENU_GAP
    const top =
      below + box.height > window.innerHeight - VIEWPORT_MARGIN
        ? Math.max(VIEWPORT_MARGIN, rect.top - box.height - MENU_GAP)
        : below
    menu.style.top = `${Math.round(top)}px`
    const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left, window.innerWidth - box.width - VIEWPORT_MARGIN))
    menu.style.left = `${Math.round(left)}px`
  }

  /** The selection's on-screen box, or null when it has no measurable area. */
  private selectionRect(): DOMRect | null {
    const selection = window.getSelection()
    if (selection === null || selection.rangeCount === 0) return null
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    return rect.width === 0 && rect.height === 0 ? null : rect
  }

  private readonly dismissOnPointerDown = (event: Event): void => {
    if (this.menu !== null && !this.menu.contains(event.target as Node)) {
      this.closeMenu()
    }
  }

  private readonly dismissOnKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') this.closeMenu()
  }

  private readonly dismiss = (): void => {
    this.closeMenu()
  }

  private closeMenu(): void {
    this.menu?.remove()
    this.menu = null
    document.removeEventListener('pointerdown', this.dismissOnPointerDown, true)
    document.removeEventListener('keydown', this.dismissOnKeyDown, true)
    window.removeEventListener('scroll', this.dismiss, true)
    window.removeEventListener('resize', this.dismiss)
  }
}
