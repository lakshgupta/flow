/**
 * Arrow-key travel between blocks, including the blocks that hold no text.
 *
 * A paragraph, heading or list item is editable, so Editor.js's caret moves
 * inside it and, at its edge, into the neighbouring editable block. An image,
 * diagram, PDF or divider has no editable text, and the caret could not reach
 * it at all: Down at the end of the line above did nothing, so there was no
 * keyboard way to select the image and act on it.
 *
 * This module makes every block reachable:
 *   - the caret at the last line of a block moves to the next block, which is
 *     the start of an image; the image is selected (`flow-block-selected`) and
 *     shows a blinking caret line in front of it, so typing a character starts
 *     a text line above the image;
 *   - the caret at the first line of a block moves to the previous block,
 *     which is the end of an image;
 *   - a block reached this way is selected and takes Backspace / Delete, so
 *     the image can be removed without the mouse;
 *   - Backspace at the start of a text block removes the image just above it,
 *     the same way a text caret deletes the character before it;
 *   - a selected block shows a delete button, for the mouse;
 *   - Tab / Shift+Tab on a selected block indent and outdent it, the same as
 *     the block settings menu, so an image nested in a list stays a list item.
 *
 * Clicking a block that holds no text selects it too: from there Tab indents it.
 * Mid-line presses are left alone: the browser's own caret moves there.
 */

import { isTabKey } from './keyboard'

/** The editor surface a selected block is rendered in. */
const BLOCK = '.ce-block'
const SELECTED = 'flow-block-selected'
const CONTENT = ':scope > .ce-block__content'
const DELETE_BUTTON = 'flow-block-delete'
const EDITABLE = '[contenteditable="true"], textarea, input, select'
/**
 * The picture, drawing or rule a block shows. A click on it selects the block
 * even when the block also has an editable caption: the picture itself cannot
 * hold a caret, and without the selection Tab / Backspace did nothing there.
 */
const MEDIA = 'img, canvas, iframe, video, audio, .ce-delimiter'
/**
 * A control that acts on its own click. Selecting the block on the same
 * pointerdown moved focus to the block and could scroll the pane, so the click
 * landed on the block instead of the button: the first click did nothing. Only
 * reaches blocks without editable text, since a text block keeps its caret.
 */
const CONTROL = 'button, a[href], input, select, textarea'

const TRASH_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>'

/**
 * Content that owns its own pointer behaviour. The PDF reader is the case: its
 * pages are a text surface, and selecting a word there must not turn into
 * selecting the block, which focused the block and cancelled the selection.
 */
const OWNS_POINTER = '[data-flow-own-pointer="true"]'

export interface BlockCaretHost {
  /** Put the editor caret in the block at `index`. */
  caretTo: (index: number, position: 'start' | 'end') => void
  /** Remove the block at `index`. */
  deleteBlock: (index: number) => void
  /** Indent (`1`) or outdent (`-1`) the block at `index`. */
  indentBlock?: (index: number, delta: number) => void
  /**
   * Open a text line next to the block at `index` and put `text` in it. Used
   * for the first character typed while a media block is selected: the line
   * appears above the image and the writer keeps typing.
   */
  insertTextBlock?: (index: number, position: 'before' | 'after', text: string) => void
}

/** Every rendered block, in document order. */
function blocks(holder: HTMLElement): HTMLElement[] {
  return Array.from(holder.querySelectorAll<HTMLElement>(BLOCK))
}

/** True when the block owns something that can hold a caret. */
function hasEditable(block: HTMLElement): boolean {
  return block.querySelector(EDITABLE) !== null
}

/** The block the current selection sits in. */
function blockOfSelection(host: HTMLElement): HTMLElement | null {
  const selection = window.getSelection()
  if (selection === null || selection.rangeCount === 0) return null
  const node = selection.getRangeAt(0).startContainer
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  const block = element?.closest(BLOCK) ?? null
  return block !== null && host.contains(block) && block instanceof HTMLElement ? block : null
}

/** True when the collapsed caret is at the first (`-1`) or last (`1`) line. */
function caretAtEdge(block: HTMLElement, direction: 1 | -1): boolean {
  const selection = window.getSelection()
  if (selection === null || selection.rangeCount === 0 || !selection.isCollapsed) return false
  const range = selection.getRangeAt(0)
  if (!block.contains(range.startContainer)) return false
  const probe = document.createRange()
  probe.selectNodeContents(block)
  if (direction === 1) probe.setStart(range.startContainer, range.startOffset)
  else probe.setEnd(range.startContainer, range.startOffset)
  return probe.toString().trim() === ''
}

/** A key that types a character (`a`, `A`, `,`) rather than runs a command. */
function isPrintableKey(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return false
  return event.key.length === 1
}

export class BlockCaretNavigation {
  private readonly holder: HTMLElement
  private readonly host: BlockCaretHost

  constructor(holder: HTMLElement, host: BlockCaretHost) {
    this.holder = holder
    this.host = host
    holder.addEventListener('keydown', this.handleKeyDown, true)
    holder.addEventListener('focusout', this.handleFocusOut)
    holder.addEventListener('pointerdown', this.handlePointerDown, true)
    holder.addEventListener('click', this.handleClick, true)
  }

  destroy(): void {
    this.holder.removeEventListener('keydown', this.handleKeyDown, true)
    this.holder.removeEventListener('focusout', this.handleFocusOut)
    this.holder.removeEventListener('pointerdown', this.handlePointerDown, true)
    this.holder.removeEventListener('click', this.handleClick, true)
    this.clearSelection()
  }

  /**
   * Focus the block at `index`: the caret when it holds text, a selection when
   * it does not. Used after a block is inserted in place of an empty line.
   */
  focusBlock(index: number): void {
    this.moveTo(index, 'start')
  }

  /** The block reached with the arrows, while it is selected. */
  private selectedBlock(): HTMLElement | null {
    return this.holder.querySelector<HTMLElement>(`${BLOCK}.${SELECTED}`)
  }

  private select(block: HTMLElement): void {
    this.clearSelection()
    block.tabIndex = -1
    // Focus first: moving focus fires `focusout` on the element that held it,
    // and the selection class must not be cleared by that event.
    block.focus({ preventScroll: false })
    block.classList.add(SELECTED)
    this.showDeleteButton(block)
    if (typeof block.scrollIntoView === 'function') block.scrollIntoView({ block: 'nearest' })
  }

  /** A mouse way out: the selected block carries its own delete button. */
  private showDeleteButton(block: HTMLElement): void {
    const content = block.querySelector<HTMLElement>(CONTENT)
    if (content === null || content.querySelector(`.${DELETE_BUTTON}`) !== null) return
    const button = document.createElement('button')
    button.type = 'button'
    button.className = DELETE_BUTTON
    button.title = 'Delete block'
    button.setAttribute('aria-label', 'Delete block')
    button.innerHTML = TRASH_ICON
    content.appendChild(button)
  }

  /** A selection inside this editor is not a reason to drop a selected block. */
  private readonly handleFocusOut = (event: FocusEvent): void => {
    const next = event.relatedTarget
    if (next instanceof Node && this.holder.contains(next)) return
    this.clearSelection()
  }

  private readonly clearSelection = (): void => {
    this.holder.querySelectorAll<HTMLElement>(`.${SELECTED}`).forEach((block) => {
      block.classList.remove(SELECTED)
      if (block.getAttribute('tabindex') === '-1') block.removeAttribute('tabindex')
    })
    this.holder.querySelectorAll<HTMLElement>(`.${DELETE_BUTTON}`).forEach((button) => button.remove())
  }

  /** Move to a block: the caret when it is editable, a selection when not. */
  private moveTo(index: number, position: 'start' | 'end'): void {
    const all = blocks(this.holder)
    const block = all[index]
    if (block === undefined) return
    if (hasEditable(block)) {
      this.clearSelection()
      this.host.caretTo(index, position)
      return
    }
    this.select(block)
  }

  /** Remove the block at `index` and put the caret on its neighbour. */
  private deleteAt(index: number): void {
    this.clearSelection()
    this.host.deleteBlock(index)
    const remaining = blocks(this.holder)
    if (remaining.length === 0) return
    this.moveTo(Math.min(index, remaining.length - 1), 'end')
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    const selected = this.selectedBlock()
    if (selected !== null) {
      this.handleSelectedBlockKey(event, selected)
      return
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) return

    // Backspace at the start of a line removes the media block above it, the
    // way a text caret deletes the character before it. Editor.js cannot merge
    // into a block that holds no text, so it would otherwise delete this line.
    if (event.key === 'Backspace') {
      this.deleteBlockAbove(event)
      return
    }

    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return

    const block = blockOfSelection(this.holder)
    if (block === null) return
    const direction = event.key === 'ArrowDown' ? 1 : -1
    if (!caretAtEdge(block, direction)) return
    const index = blocks(this.holder).indexOf(block)
    if (index < 0) return
    const target = index + direction
    if (target < 0 || target >= blocks(this.holder).length) return
    // Leave editable neighbours to Editor.js: only step in when the caret
    // cannot enter the block on its own.
    if (hasEditable(blocks(this.holder)[target])) return
    event.preventDefault()
    event.stopPropagation()
    this.moveTo(target, direction > 0 ? 'start' : 'end')
  }

  /** Backspace on the first character of a line: remove the image above it. */
  private deleteBlockAbove(event: KeyboardEvent): void {
    const block = blockOfSelection(this.holder)
    if (block === null || !block.contains(event.target as Node)) return
    if (!caretAtEdge(block, -1)) return
    const all = blocks(this.holder)
    const index = all.indexOf(block)
    if (index <= 0) return
    if (hasEditable(all[index - 1])) return
    event.preventDefault()
    event.stopPropagation()
    // Keep the caret in this line; only the block above it goes away.
    this.clearSelection()
    this.host.deleteBlock(index - 1)
  }

  /**
   * A block with no text behaves like a selected object: clicking it selects
   * it rather than dropping focus to the page. Clicking the picture of a block
   * that also holds a caption selects the block too, so Tab, Shift+Tab and
   * Backspace act on it; the caption is still a text field and keeps the caret.
   */
  private readonly handlePointerDown = (event: Event): void => {
    const target = event.target
    if (!(target instanceof Element) || !this.holder.contains(target)) {
      this.clearSelection()
      return
    }
    const block = target.closest<HTMLElement>(BLOCK)
    if (block === null || !this.holder.contains(block)) {
      this.clearSelection()
      return
    }
    // A surface that reads the pointer itself (the PDF reader's text layer)
    // keeps it: selecting the block here focused the block and cancelled the
    // text selection the writer was making.
    if (target.closest(OWNS_POINTER) !== null) {
      this.clearSelection()
      return
    }
    // A button or link in the block handles its own click (Run on a command
    // block, Open in panel on a PDF): keep the pointer, do not select.
    if (target.closest(CONTROL) !== null) {
      this.clearSelection()
      return
    }
    // A picture that sits inside text (an inline image in a paragraph or a
    // list item) keeps the caret in that text; only a media block's own
    // picture, with no editable element around it, selects the block.
    if (target.closest(MEDIA) !== null && target.closest(EDITABLE) === null) {
      this.select(block)
      return
    }
    if (hasEditable(block)) {
      this.clearSelection()
      return
    }
    this.select(block)
  }

  /** The delete button on a selected block. */
  private readonly handleClick = (event: Event): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    const button = target.closest<HTMLElement>(`.${DELETE_BUTTON}`)
    if (button === null || !this.holder.contains(button)) return
    const block = button.closest<HTMLElement>(BLOCK)
    if (block === null) return
    const index = blocks(this.holder).indexOf(block)
    if (index < 0) return
    event.preventDefault()
    event.stopPropagation()
    this.deleteAt(index)
  }

  /** Keys on a selected image or diagram: type above it, indent, move, delete. */
  private handleSelectedBlockKey(event: KeyboardEvent, block: HTMLElement): void {
    const index = blocks(this.holder).indexOf(block)
    if (index < 0) return
    if (isTabKey(event) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      event.stopPropagation()
      this.host.indentBlock?.(index, event.shiftKey ? -1 : 1)
      return
    }
    // The caret in front of the image is where the writer types: the first
    // character opens a text line above the image and lands in it.
    if (isPrintableKey(event)) {
      event.preventDefault()
      event.stopPropagation()
      this.clearSelection()
      this.host.insertTextBlock?.(index, 'before', event.key)
      return
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      this.moveTo(index + (event.key === 'ArrowDown' ? 1 : -1), event.key === 'ArrowDown' ? 'start' : 'end')
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      this.moveTo(index, 'end')
      return
    }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault()
      event.stopPropagation()
      this.deleteAt(index)
    }
  }
}
