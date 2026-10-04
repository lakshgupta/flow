/**
 * Multi-item selection for `nested-list` blocks.
 *
 * `nested-list` renders **one `contenteditable` per item**, and a browser never
 * lets a selection cross an editing-host boundary: a native drag that starts
 * inside one item is clamped to it (`window.getSelection().toString()` returns
 * the anchor item's text, a programmatic range across items reports only the
 * anchor's text too, and Blink keeps just one range even if a second is added).
 * The built-in inline tools wrap through `document.execCommand`, which is
 * clamped to the same host.
 *
 * So the run is owned here, in the editor shell, rather than by the browser:
 *
 *   - **The drag is ours.** A pointer drag that starts inside one item and
 *     reaches a sibling selects the whole run of items between them, marked with
 *     `LIST_RUN_ATTRIBUTE` and backed by a real document range that spans the
 *     items (which is what paints them as selected).
 *   - **Marks are applied per item.** `applyPerItem` splits the range at every
 *     editing host and runs the mark once per item, so the result does not
 *     depend on a host-spanning range or on `execCommand`. Our own inline tools
 *     use it directly.
 *   - **Legacy commands are fanned out.** `bold`/`italic` are Editor.js's own
 *     `execCommand` tools, which cannot be reimplemented here without forking
 *     them; while a run is selected the command is applied once per item
 *     instead (`installExecCommandFanOut`), which is what makes the plain
 *     toolbar buttons work on a run.
 *
 * See docs/architecture.md, "Multi-item list selection", for the measurements
 * behind each of those statements.
 */

const LIST_CLASS = 'cdx-nested-list'
const ITEM_CLASS = 'cdx-nested-list__item'
const ITEM_CONTENT_CLASS = 'cdx-nested-list__item-content'

/**
 * Set on every item of the selected run. The run is also a real DOM selection,
 * but only the attribute names every item explicitly — the browser reports a
 * cross-host selection as a single item's text, so this is the machine-readable
 * record of what is selected.
 */
export const LIST_RUN_ATTRIBUTE = 'data-flow-list-selected'

/**
 * Commands fanned out across a run. Both are plain toggles with no state
 * machine of their own, so applying them once per item is exactly equivalent to
 * applying them to a single-item selection. `createLink`/`unlink` (the link
 * tool's fake-caret state machine) and the inline-code tool's `insertHTML` are
 * deliberately not listed — see the follow-up recorded on the task.
 */
const PER_ITEM_COMMANDS = new Set(['bold', 'italic'])

/**
 * Controls that act *on* the run: pressing one must not clear it. The inline
 * toolbar is the whole reason a run exists, and the palette / turn-into menus
 * are opened from it. Everything else — another block, the toolbox, plain text
 * — starts a new gesture and does clear the run.
 */
const RUN_CONTROLS = '.ce-inline-toolbar, .flow-ink-picker, .flow-turn-into'

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

function asElement(node: Node | null): Element | null {
  if (node === null) return null
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
}

/** The item (`<li>`) a node belongs to, or null when it is not inside a list. */
export function itemOf(node: Node | null): HTMLElement | null {
  return asElement(node)?.closest<HTMLElement>(`.${ITEM_CLASS}`) ?? null
}

/** The nested-list root (`<ul>`/`<ol>`) a node's item belongs to, or null. */
export function listOf(node: Node | null): HTMLElement | null {
  const item = itemOf(node)
  return item?.parentElement?.closest<HTMLElement>(`.${LIST_CLASS}`) ?? null
}

/** An item's own text host (not its children's). */
export function contentOf(item: HTMLElement): HTMLElement | null {
  return item.querySelector<HTMLElement>(`:scope > .cdx-nested-list__item-body > .${ITEM_CONTENT_CLASS}`)
}

/** Every item of a list, nested ones included, in document order. */
export function itemsOf(list: HTMLElement): HTMLElement[] {
  return Array.from(list.querySelectorAll<HTMLElement>(`.${ITEM_CLASS}`))
}

/**
 * The run of items from `from` to `to` (inclusive), or null when the two are not
 * in the same list. The run is in document order, so an upward drag works the
 * same way as a downward one.
 */
export function runOf(from: HTMLElement, to: HTMLElement): HTMLElement[] | null {
  if (from === to) return null
  const list = listOf(from)
  if (list === null || list !== listOf(to)) return null
  const items = itemsOf(list)
  const first = items.indexOf(from)
  const last = items.indexOf(to)
  if (first < 0 || last < 0) return null
  return first <= last ? items.slice(first, last + 1) : items.slice(last, first + 1)
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

/** The window's single range, or null when there is no selection. */
export function currentRange(): Range | null {
  const selection = window.getSelection()
  return selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
}

/** Replace the window selection with `range`. */
export function setSelectionRange(range: Range): void {
  const selection = window.getSelection()
  if (selection === null) return
  selection.removeAllRanges()
  selection.addRange(range)
}

/**
 * A range covering `items` from the start of the first item's text to the end of
 * the last one's. An item's children list lives beside its text host (not inside
 * it), so the range stops at the item's own text rather than swallowing its
 * subtree.
 */
export function rangeOverItems(items: HTMLElement[]): Range | null {
  const first = items[0] === undefined ? null : contentOf(items[0])
  const last = items[items.length - 1] === undefined ? null : contentOf(items[items.length - 1])
  if (first === null || last === null) return null
  const range = document.createRange()
  range.setStart(first, 0)
  range.setEnd(last, last.childNodes.length)
  return range
}

/** The items of the list `range` starts in that the range covers. */
export function itemsInRange(range: Range): HTMLElement[] {
  const list = listOf(range.startContainer)
  if (list === null) return []
  return itemsOf(list).filter((item) => range.intersectsNode(item))
}

/** True when `range` covers every item of `items`. */
export function rangeCoversItems(range: Range, items: HTMLElement[]): boolean {
  if (items.length === 0) return false
  return items.every((item) => range.intersectsNode(item))
}

/**
 * Split a range into one sub-range per item host it covers, clipped to each
 * host's text. This is what makes a mark apply item by item: the sub-ranges are
 * ordinary single-host ranges, which every DOM range operation handles normally.
 * Items the range only touches at a boundary (a collapsed part) are skipped.
 */
export function splitRangeByItem(range: Range): Range[] {
  const parts: Range[] = []
  for (const item of itemsInRange(range)) {
    const content = contentOf(item)
    if (content === null) continue
    const part = clampToContent(range, content)
    if (part !== null) parts.push(part)
  }
  return parts
}

function clampToContent(range: Range, content: HTMLElement): Range | null {
  const bounds = document.createRange()
  bounds.selectNodeContents(content)
  const part = document.createRange()
  if (range.compareBoundaryPoints(Range.START_TO_START, bounds) > 0) {
    part.setStart(range.startContainer, range.startOffset)
  } else {
    part.setStart(content, 0)
  }
  if (range.compareBoundaryPoints(Range.END_TO_END, bounds) < 0) {
    part.setEnd(range.endContainer, range.endOffset)
  } else {
    part.setEnd(content, content.childNodes.length)
  }
  return part.collapsed ? null : part
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

// The document has one selection, so there is only ever one run — even when the
// thread panel and the main editor — and therefore one selector each — are
// mounted at the same time.
let items: HTMLElement[] = []

/** The items of the live run, or an empty array when nothing is run-selected. */
export function runItems(): HTMLElement[] {
  return items
}

/** Mark `next` as the run and select it; an empty list clears the run. */
export function setRun(next: HTMLElement[]): void {
  for (const item of items) item.removeAttribute(LIST_RUN_ATTRIBUTE)
  items = next
  for (const item of items) item.setAttribute(LIST_RUN_ATTRIBUTE, 'true')
  if (items.length === 0) return
  const range = rangeOverItems(items)
  if (range !== null) setSelectionRange(range)
}

/** Drop the run (and with it the browser selection over it). */
export function clearRun(): void {
  const had = items.length > 0
  setRun([])
  if (had) window.getSelection()?.removeAllRanges()
}

/**
 * Run `apply` once per item the range covers, then re-select the run.
 *
 * A multi-item selection cannot be marked in one pass: Editor.js hands tools the
 * whole (host-spanning) range, and a single `extractContents()` + `insertNode()`
 * over it would lift whole `<li>`s into the wrapper, which the list tool's
 * `save()` then cannot find (data loss). Splitting first keeps every operation
 * inside one host.
 *
 * The window selection is moved to each part before its turn, because Editor.js
 * hands tools a range but leaves their supporting helpers — `selection.
 * findParentTag`, `selection.expandToTag` — reading the live selection. With the
 * selection on the part, a tool's existing single-host logic works unchanged, so
 * a tool only has to say *what* the mark is, not where it goes.
 *
 * Returns the number of items covered.
 */
export function applyPerItem(range: Range, apply: (part: Range) => void): number {
  const parts = splitRangeByItem(range)
  // Not a list at all (paragraph, heading, quote…): the ordinary one-host path,
  // with the live selection left exactly where the tool expects it.
  if (parts.length === 0) {
    apply(range)
    return 1
  }
  if (parts.length === 1) {
    apply(parts[0])
    return 1
  }
  for (const part of parts) {
    setSelectionRange(part)
    apply(part)
  }
  const run = itemsInRange(range)
  if (run.length > 0) setRun(run)
  return parts.length
}

// ---------------------------------------------------------------------------
// Drag / click selection
// ---------------------------------------------------------------------------

/** Options for {@link ListRunSelector}. */
export interface ListRunSelectorOptions {
  /**
   * Called with the item the pointer went down on, so the shell can remember an
   * anchor for shift-click run selection across separate presses.
   */
  onAnchor?: (item: HTMLElement) => void
  /** Called whenever the run changes (including when it clears). */
  onChange?: (run: HTMLElement[]) => void
}

type DragState = {
  /** The item the pointer went down on. */
  anchor: HTMLElement
  /** The item the run currently ends at, kept when the pointer leaves the list. */
  target: HTMLElement
  /** True once the pointer reached a sibling item and the run is live. */
  active: boolean
}

/**
 * Turns a pointer drag inside a `nested-list` into a whole-run selection.
 *
 * `attach` binds to the editor holder (the shell owns the drag, not the list
 * tool); the document-level move/up listeners are added per gesture so a pointer
 * that leaves the editor still ends the drag cleanly.
 *
 * `Shift`+click selects from the last anchor to the clicked item, which is the
 * keyboard/mouse affordance for a run when a drag is awkward.
 */
export class ListRunSelector {
  private options: ListRunSelectorOptions
  private roots = new Set<HTMLElement>()
  private drag: DragState | null = null
  private lastAnchor: HTMLElement | null = null

  constructor(options: ListRunSelectorOptions = {}) {
    this.options = options
  }

  /** The item a shift-click extends from (the last plain pointer-down target). */
  get anchor(): HTMLElement | null {
    return this.lastAnchor
  }

  attach(root: HTMLElement): void {
    if (this.roots.has(root)) return
    this.roots.add(root)
    root.addEventListener('pointerdown', this.onPointerDown)
  }

  detach(root: HTMLElement): void {
    if (!this.roots.delete(root)) return
    root.removeEventListener('pointerdown', this.onPointerDown)
    this.endDrag()
    // A run whose items lived in this root must not outlive it.
    const run = runItems()
    if (run.length > 0 && run.every((item) => root.contains(item))) {
      clearRun()
      this.options.onChange?.([])
    }
  }

  /** Select a run that was decided elsewhere (the shell's shift-click path). */
  select(from: HTMLElement, to: HTMLElement): HTMLElement[] | null {
    const run = runOf(from, to)
    if (run === null) return null
    setRun(run)
    this.options.onChange?.(run)
    return run
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return
    const target = event.target instanceof Node ? event.target : null
    const element = asElement(target)
    // The toolbar (and our own popovers) act on the run being shown — pressing
    // them is the run's purpose, not the start of a new selection.
    if (element !== null && element.closest(RUN_CONTROLS) !== null) return

    const item = itemOf(target)

    // Shift extends from the previous anchor, exactly like a native shift-click.
    if (event.shiftKey && item !== null && this.lastAnchor !== null && listOf(this.lastAnchor) === listOf(item)) {
      const run = this.select(this.lastAnchor, item)
      if (run !== null) {
        event.preventDefault()
        return
      }
    }

    // Any other press is the start of a new gesture, which ends the run. The
    // browser then places its own caret / one-host selection as usual.
    if (runItems().length > 0) {
      clearRun()
      this.options.onChange?.([])
    }
    if (item === null) return

    this.lastAnchor = item
    this.options.onAnchor?.(item)
    this.drag = { anchor: item, target: item, active: false }
    document.addEventListener('pointermove', this.onPointerMove, true)
    document.addEventListener('pointerup', this.onPointerUp, true)
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    const drag = this.drag
    if (drag === null) return
    const hit = itemOf(document.elementFromPoint(event.clientX, event.clientY))
    // Reaching the anchor again (or leaving the list) keeps the last target, so
    // a drag past the end of the list extends to its last item.
    if (hit !== null && !drag.anchor.contains(hit) && hit !== drag.anchor) drag.target = hit
    else if (hit === drag.anchor) drag.target = drag.anchor

    if (drag.target === drag.anchor) {
      if (drag.active) {
        drag.active = false
        clearRun()
        this.options.onChange?.([])
      }
      return
    }

    const run = runOf(drag.anchor, drag.target)
    if (run === null) return
    drag.active = true
    setRun(run)
    this.options.onChange?.(run)
  }

  private readonly onPointerUp = (): void => {
    this.endDrag()
    // A finished run stays selected: the inline toolbar acts on it next.
  }

  private endDrag(): void {
    this.drag = null
    document.removeEventListener('pointermove', this.onPointerMove, true)
    document.removeEventListener('pointerup', this.onPointerUp, true)
  }
}

// ---------------------------------------------------------------------------
// execCommand fan-out
// ---------------------------------------------------------------------------

type ExecCommand = (command: string, showUI?: boolean, value?: string) => boolean

/** The browser's own `execCommand`, kept to delegate to (called with `document`). */
let unpatchedExecCommand: ExecCommand | null = null
let patched = false
let installed = 0

/**
 * Apply Editor.js's `execCommand`-based tools once per item while a run is
 * selected.
 *
 * A cross-host range is clamped to the anchor item by `execCommand`, so without
 * this a run would only ever get its first item marked. The patch is installed
 * once for the whole module and is otherwise a plain pass-through — it defers to
 * the browser unless the live run covers the current selection and the command
 * is a plain toggle — so Editor.js's other uses (copy, delete, insertHTML) are
 * untouched.
 *
 * Returns a function that removes the patch (reference-counted, because the
 * thread panel and the main editor can both be mounted).
 */
export function installExecCommandFanOut(): () => void {
  installed += 1
  if (!patched) {
    const current: unknown = document.execCommand
    unpatchedExecCommand = typeof current === 'function' ? (current as ExecCommand) : null
    document.execCommand = fanOutExecCommand
    patched = true
  }
  return () => {
    installed -= 1
    if (installed > 0 || !patched) return
    if (unpatchedExecCommand !== null) document.execCommand = unpatchedExecCommand
    else delete (document as { execCommand?: unknown }).execCommand
    unpatchedExecCommand = null
    patched = false
  }
}

function fanOutExecCommand(command: string, showUI?: boolean, value?: string): boolean {
  const original = unpatchedExecCommand
  const run = runItems()
  if (original === null || run.length < 2 || !PER_ITEM_COMMANDS.has(command.toLowerCase())) {
    return original === null ? false : original.call(document, command, showUI, value)
  }
  const range = currentRange()
  if (range === null || !rangeCoversItems(range, run)) return original.call(document, command, showUI, value)

  for (const part of splitRangeByItem(range)) {
    setSelectionRange(part)
    original.call(document, command, showUI, value)
  }
  const restored = rangeOverItems(run)
  if (restored !== null) setSelectionRange(restored)
  return true
}
