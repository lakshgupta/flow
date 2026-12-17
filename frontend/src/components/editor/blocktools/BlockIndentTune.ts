/**
 * Global Editor.js block tune: per-block indentation.
 *
 * Lists own their nesting — `list-item.depth`, driven by Tab/Shift+Tab — but the
 * other blocks (tables, images, diagrams, code, quotes, PDFs, paragraphs) have
 * no nesting model at all. Rather than teach each tool a new field, including
 * the third-party table and image tools whose data shapes this editor does not
 * own, the level lives in the tune channel: `tunes.flowIndent = { indent }`.
 * Tune data round-trips through `blocks_json`, so the indentation is saved with
 * the block and needs no markdown representation.
 *
 * The level renders as a left offset on the block's content column, so the
 * block keeps its own width and the `+`/drag lane stays where it is. The
 * Indent/Outdent rows appear in every block's settings menu (the drag handle),
 * except for list items, where they would fight the list's structural depth.
 */

import type { API, BlockAPI, ToolConfig } from '@editorjs/editorjs'

import type { FlowBlock } from '../../../blockEditor/markdownCodec'
import {
  MAX_BLOCK_INDENT,
  NESTING_INDENT_PX,
  NESTING_MARKER_REM,
  normalizeBlockIndent,
} from '../../../blockEditor/blockIndent'
import { isTabKey } from './keyboard'

// Re-exported so the tune stays the one place callers reach for its rules.
export { MAX_BLOCK_INDENT, NESTING_INDENT_PX, NESTING_MARKER_REM, normalizeBlockIndent }

const INDENT_VARIABLE = '--flow-block-indent'

const INDENT_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h18M3 16h18M7 12h10M10 9l3 3-3 3"/></svg>'

const OUTDENT_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h18M3 16h18M7 12h10M17 9l-3 3 3 3"/></svg>'

/** Write one level onto a block's content column. */
export function applyBlockIndent(content: HTMLElement, indent: number): void {
  const level = normalizeBlockIndent(indent)
  if (level === 0) {
    content.style.removeProperty(INDENT_VARIABLE)
  } else {
    // The list's nesting rhythm plus its marker column: a nested block then
    // starts on the same column as the text of an item at that depth, so it
    // reads as part of the list instead of a line of its own.
    content.style.setProperty(
      INDENT_VARIABLE,
      `calc(${level * NESTING_INDENT_PX}px + ${NESTING_MARKER_REM}rem)`,
    )
  }
  content.dataset.flowIndent = String(level)
}

/**
 * Lists are the one block family that owns Tab for itself: indenting a list
 * item means changing its `depth`, not offsetting the block. Every other block
 * indents as a whole, including table cells, image captions and code textareas.
 */
const STRUCTURAL_NESTING = '.flow-list-item'

/**
 * The code block's editing surface. Tab there indents code text, so the block
 * must not also shift; the tool handles the key itself.
 */
const CODE_EDITOR = 'textarea.flow-code-input'

/**
 * The `[[reference` picker is open. It reads Tab as "close the picker" and
 * listens on the holder after this resolver does, so indenting here would also
 * restructure the block behind a dismissed suggestion list.
 */
const OPEN_REFERENCE_PICKER = '.flow-reference-autocomplete:not([hidden])'

/** A block's rendered level: a list item's `depth`, or its `flowIndent`. */
function renderedLevel(block: HTMLElement): number {
  const item = block.querySelector<HTMLElement>(':scope > .ce-block__content .flow-list-item')
  if (item !== null) return normalizeBlockIndent(item.dataset.depth)
  return normalizeBlockIndent(block.querySelector<HTMLElement>(':scope > .ce-block__content')?.dataset.flowIndent)
}

/**
 * The level Tab (`delta > 0`) or Shift+Tab gives a block, the way an outliner
 * does it: Tab puts the block under the block above it, so its new level is the
 * level above plus one — not simply one step past where it already was. An
 * image after a top-level item therefore lands at level 1, and the same image
 * after a level-1 block lands at level 2.
 *
 * A block that already sits at the level under the block above (its first
 * child) has nowhere to go, so Tab leaves it alone; Shift+Tab always takes one
 * level off. Null means "no change or not ours".
 */
export function nextBlockIndent(
  holder: HTMLElement,
  block: HTMLElement,
  delta: number,
): { block: HTMLElement; content: HTMLElement; from: number; to: number } | null {
  const content = block.querySelector<HTMLElement>(':scope > .ce-block__content')
  if (content === null) return null
  const from = normalizeBlockIndent(content.dataset.flowIndent)

  if (delta < 0) {
    const to = from - 1
    if (to < 0) return null
    return { block, content, from, to }
  }

  const blocks = Array.from(holder.querySelectorAll<HTMLElement>('.ce-block'))
  const index = blocks.indexOf(block)
  // Nothing above it: there is no block to become a child of.
  if (index <= 0) return null
  const to = normalizeBlockIndent(renderedLevel(blocks[index - 1]) + 1)
  // Tab only ever nest deeper. A first child (already at that level) and a
  // block above a shallower one both keep their place.
  if (to <= from) return null
  return { block, content, from, to }
}

/**
 * What a Tab / Shift+Tab press should do to the block under the caret.
 *
 * Null means "not ours": the key was something else, the caret is outside this
 * editor or in editor chrome rather than block content, the block is a list
 * item, or the caret is in the code block's own textarea (which indents code).
 * The caller applies {@link applyBlockIndent} to `content` and asks the editor
 * for a change.
 */
export function resolveBlockIndentKey(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'keyCode' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target' | 'isComposing'>,
  holder: HTMLElement,
): { block: HTMLElement; content: HTMLElement; from: number; to: number } | null {
  if (!isTabKey(event) || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) {
    return null
  }
  const target = event.target
  if (!(target instanceof HTMLElement) || !holder.contains(target)) return null
  if (target.ownerDocument.querySelector(OPEN_REFERENCE_PICKER) !== null) return null

  const block = target.closest<HTMLElement>('.ce-block')
  const content = block?.querySelector<HTMLElement>(':scope > .ce-block__content') ?? null
  if (block === null || content === null) return null
  // Editor chrome (toolbars, popovers, the drag-handle menu) sits outside the
  // block's content column and keeps its own focus handling.
  if (!content.contains(target)) return null
  if (target.closest(STRUCTURAL_NESTING) !== null) return null
  if (target.closest(CODE_EDITOR) !== null) return null

  return nextBlockIndent(holder, block, event.shiftKey ? -1 : 1)
}

/**
 * Apply the stored level of every rendered block. Runs after each render pass
 * next to the block-id stamping, so indentation is on screen before any
 * settings menu is opened.
 */
export function stampBlockIndents(holder: HTMLElement, blocks: readonly FlowBlock[]): void {
  holder.querySelectorAll<HTMLElement>('.ce-block').forEach((element, index) => {
    const content = element.querySelector<HTMLElement>(':scope > .ce-block__content')
    if (content === null) return
    const tune = blocks[index]?.tunes?.['flowIndent'] as { indent?: unknown } | undefined
    applyBlockIndent(content, normalizeBlockIndent(tune?.indent))
  })
}

/**
 * One row in the block settings menu. This is Editor.js's `MenuConfig` item
 * shape, spelled out locally because the package does not export the type from
 * its root entry.
 */
export type BlockTuneMenuItem = {
  icon: string
  title: string
  onActivate: () => void
  /** Highlight the row as the current choice. */
  isActive?: boolean
  /** Shared key makes same-key rows behave like a radio group. */
  toggle?: string
}

type BlockIndentTuneOptions = {
  api?: API
  config?: ToolConfig
  block?: BlockAPI
  data?: { indent?: unknown }
}

export class BlockIndentTune {
  static get isTune(): boolean {
    return true
  }

  private readonly block?: BlockAPI
  private indent: number
  /** Content column handed over by `wrap`; the click path reuses it. */
  private content: HTMLElement | null = null

  constructor({ block, data }: BlockIndentTuneOptions) {
    this.block = block
    this.indent = normalizeBlockIndent(data?.indent)
  }

  /**
   * Persist the level with the block (`tunes.flowIndent`). The rendered column
   * is the live state: Tab / Shift+Tab in the editor changes it without opening
   * this menu, so the value on screen is what gets written rather than the
   * level this instance last saw.
   */
  save(): { indent: number } {
    const rendered = (this.content ?? this.contentColumn())?.dataset.flowIndent
    if (rendered !== undefined) this.indent = normalizeBlockIndent(rendered)
    return { indent: this.indent }
  }

  /**
   * Editor.js hands a tune its tool's content on render; applying the level
   * here keeps a freshly rendered block indented without waiting for a save.
   */
  wrap(content: HTMLElement): HTMLElement {
    if (!this.isListBlock()) {
      this.content = content
      applyBlockIndent(content, this.indent)
    }
    return content
  }

  /**
   * The settings-menu rows. A list item returns none: its `depth` already
   * indents it, and a second visual offset would misalign the marker column.
   */
  render(): BlockTuneMenuItem[] {
    if (this.isListBlock()) return []
    return [
      {
        icon: INDENT_ICON,
        title: 'Indent',
        onActivate: () => this.changeIndent(1),
      },
      {
        icon: OUTDENT_ICON,
        title: 'Outdent',
        onActivate: () => this.changeIndent(-1),
      },
    ]
  }

  private isListBlock(): boolean {
    return this.block?.name === 'list-item'
  }

  private changeIndent(delta: number): void {
    const next = normalizeBlockIndent(this.indent + delta)
    if (next === this.indent) return
    this.indent = next
    const content = this.content ?? this.contentColumn()
    if (content !== null) applyBlockIndent(content, next)
    // Tune data is part of the block payload, so this is what schedules the
    // save; `documentBlocksContentKey` only ignores the `flowBlock` identity
    // tune, which is why the indent reaches the store.
    this.block?.dispatchChange()
  }

  /** The block's content column, whatever element Editor.js exposes as holder. */
  private contentColumn(): HTMLElement | null {
    const holder = this.block?.holder
    if (holder === undefined) return null
    return holder.querySelector<HTMLElement>('.ce-block__content') ?? holder
  }
}
