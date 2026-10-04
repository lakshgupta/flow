import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  LIST_RUN_ATTRIBUTE,
  ListRunSelector,
  applyPerItem,
  clearRun,
  contentOf,
  currentRange,
  installExecCommandFanOut,
  itemsInRange,
  itemsOf,
  itemOf,
  listOf,
  rangeCoversItems,
  rangeOverItems,
  runItems,
  runOf,
  setRun,
  splitRangeByItem,
} from './listSelection'

/**
 * The DOM `@editorjs/nested-list` renders: one editing host per item, with an
 * item's children list beside its text (inside the item body). `alpha`/`delta`
 * are a nested pair.
 */
function buildList(): HTMLElement {
  document.body.innerHTML = `
    <div class="ce-block__content">
      <p class="ce-paragraph">outside the list</p>
      <ul class="cdx-nested-list cdx-nested-list--unordered">
        <li class="cdx-nested-list__item"><div class="cdx-nested-list__item-body">
          <div class="cdx-nested-list__item-content" contenteditable="true">alpha item</div>
          <ul class="cdx-nested-list cdx-nested-list__item-children">
            <li class="cdx-nested-list__item"><div class="cdx-nested-list__item-body">
              <div class="cdx-nested-list__item-content" contenteditable="true">delta item</div>
            </div></li>
          </ul>
        </div></li>
        <li class="cdx-nested-list__item"><div class="cdx-nested-list__item-body">
          <div class="cdx-nested-list__item-content" contenteditable="true">bravo item</div>
        </div></li>
        <li class="cdx-nested-list__item"><div class="cdx-nested-list__item-body">
          <div class="cdx-nested-list__item-content" contenteditable="true">charlie item</div>
        </div></li>
      </ul>
    </div>`
  return document.querySelector<HTMLElement>('.cdx-nested-list') as HTMLElement
}

function items(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.cdx-nested-list__item'))
}

function contentOfIndex(index: number): HTMLElement {
  return document.querySelectorAll<HTMLElement>('.cdx-nested-list__item-content')[index]
}

/** The text host of the `index`-th item in document order (0 alpha, 1 delta, 2 bravo, 3 charlie). */
function textOfItem(index: number): HTMLElement {
  return contentOf(items()[index]) as HTMLElement
}

/** A range inside one item's text host, from `start` to `end` of its text. */
function textRange(index: number, start: number, end: number): Range {
  const content = contentOfIndex(index)
  const range = document.createRange()
  range.setStart(content.firstChild as Text, start)
  range.setEnd(content.firstChild as Text, end)
  return range
}

afterEach(() => {
  clearRun()
  document.body.innerHTML = ''
})

describe('list structure helpers', () => {
  it('reads the item and the list of a node', () => {
    const list = buildList()
    const [alpha] = items()
    expect(itemOf(alpha)).toBe(alpha)
    expect(itemOf(contentOfIndex(0))).toBe(alpha)
    expect(itemOf(document.body)).toBeNull()
    expect(listOf(alpha)).toBe(list)
    // A nested item resolves to the *inner* list, which is what makes a run stay
    // inside one list.
    expect(listOf(items()[1])).not.toBe(list)
    expect(contentOf(alpha)).toBe(contentOfIndex(0))
  })

  it('lists every item of a list in document order, nested ones included', () => {
    buildList()
    expect(itemsOf(document.querySelector<HTMLElement>('.cdx-nested-list') as HTMLElement).map((item) => contentOf(item)?.textContent)).toEqual([
      'alpha item',
      'delta item',
      'bravo item',
      'charlie item',
    ])
  })
})

describe('runOf', () => {
  it('returns the run between two items in either direction', () => {
    buildList()
    const [alpha, delta, bravo, charlie] = items()
    expect(runOf(alpha, charlie)?.map((item) => contentOf(item)?.textContent)).toEqual([
      'alpha item',
      'delta item',
      'bravo item',
      'charlie item',
    ])
    expect(runOf(bravo, alpha)?.map((item) => contentOf(item)?.textContent)).toEqual([
      'alpha item',
      'delta item',
      'bravo item',
    ])
    expect(runOf(bravo, charlie)).toHaveLength(2)
  })

  it('refuses a run that is not inside one list, or a single item', () => {
    buildList()
    const [, delta, bravo] = items()
    expect(runOf(bravo, bravo)).toBeNull()
    // delta is inside alpha's children list, bravo is not — a run cannot span
    // two lists.
    expect(runOf(delta, bravo)).toBeNull()
  })
})

describe('range helpers', () => {
  it('selects a run and reports which items it covers', () => {
    buildList()
    const [alpha, delta, bravo] = items()
    const run = runOf(alpha, bravo) as HTMLElement[]
    const range = rangeOverItems(run) as Range

    expect(rangeCoversItems(range, run)).toBe(true)
    // An item outside the run is not covered.
    expect(rangeCoversItems(range, items())).toBe(false)
    expect(itemsInRange(range)).toEqual([alpha, delta, bravo])
  })

  it('clips the range to each item it covers when splitting', () => {
    buildList()
    const range = document.createRange()
    // From the middle of alpha (index 0) to the middle of bravo (index 2).
    range.setStart(textOfItem(0).firstChild as Text, 6)
    range.setEnd(textOfItem(2).firstChild as Text, 5)

    const parts = splitRangeByItem(range)
    expect(parts).toHaveLength(3)
    // The first part starts where the selection started, not at the item's first
    // character ('alpha item' from offset 6 is 'item'); the last one stops where
    // it ended ('bravo item' up to offset 5 is 'bravo').
    expect(parts[0].toString()).toBe('item')
    expect(parts[2].toString()).toBe('bravo')
    // Items in the middle are covered whole.
    expect(parts[1].toString()).toBe('delta item')
  })

  it('returns one part for a selection inside a single item, skipping hosts it only touches', () => {
    buildList()
    const parts = splitRangeByItem(textRange(3, 0, 6))
    expect(parts).toHaveLength(1)
    expect(parts[0].toString()).toBe('charli')
  })
})

describe('the run', () => {
  it('marks every item of the run and selects it, then clears', () => {
    buildList()
    const run = runOf(items()[0], items()[2]) as HTMLElement[]
    setRun(run)

    expect(runItems()).toEqual(run)
    for (const item of run) expect(item.getAttribute(LIST_RUN_ATTRIBUTE)).toBe('true')

    const range = currentRange()
    expect(range).not.toBeNull()
    expect(rangeCoversItems(range as Range, run)).toBe(true)

    clearRun()
    expect(runItems()).toEqual([])
    for (const item of items()) expect(item.hasAttribute(LIST_RUN_ATTRIBUTE)).toBe(false)
    expect(window.getSelection()?.rangeCount).toBe(0)
  })

  it('does not run out when called with an empty list', () => {
    buildList()
    expect(() => setRun([])).not.toThrow()
    expect(runItems()).toEqual([])
  })
})

describe('applyPerItem', () => {
  it('applies the mark once per item with the selection on that item', () => {
    buildList()
    const range = document.createRange()
    range.setStart(textOfItem(0).firstChild as Text, 0)
    range.setEnd(textOfItem(2).firstChild as Text, (textOfItem(2).firstChild as Text).data.length)

    const seen: string[] = []
    const applied = applyPerItem(range, (part) => {
      // Editor.js's tool helpers read the live selection, so it must point at
      // the part being marked.
      seen.push(window.getSelection()?.toString() ?? '')
      const mark = document.createElement('mark')
      mark.appendChild(part.extractContents())
      part.insertNode(mark)
    })


    expect(applied).toBe(3)
    expect(seen).toEqual(['alpha item', 'delta item', 'bravo item'])
    // Every item was marked, and the whole run is selected again afterwards.
    expect(document.querySelectorAll('.cdx-nested-list__item-content > mark')).toHaveLength(3)
    expect(runItems()).toHaveLength(3)
  })

  it('leaves the selection to the tool for a single-item selection', () => {
    buildList()
    let inside = 0
    const applied = applyPerItem(textRange(2, 0, 6), () => {
      inside += 1
    })
    expect(applied).toBe(1)
    expect(inside).toBe(1)
    // No run: one host is the unchanged single-host path.
    expect(runItems()).toEqual([])
  })
})

describe('ListRunSelector', () => {
  it('selects a run on shift-click from the last pointer-down anchor', () => {
    buildList()
    const root = document.querySelector<HTMLElement>('.ce-block__content') as HTMLElement
    const selector = new ListRunSelector()
    selector.attach(root)

    const [alpha, delta, bravo, charlie] = items()
    // Two plain presses set the anchor; the second one is the shift-click.
    contentOfIndex(0).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    contentOfIndex(2).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    expect(selector.anchor).toBe(bravo)

    contentOfIndex(0).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    contentOfIndex(3).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, shiftKey: true }))

    expect(runItems().map((item) => contentOf(item)?.textContent)).toEqual([
      'alpha item',
      'delta item',
      'bravo item',
      'charlie item',
    ])
    expect(charlie.getAttribute(LIST_RUN_ATTRIBUTE)).toBe('true')
    expect(delta.getAttribute(LIST_RUN_ATTRIBUTE)).toBe('true')

    selector.detach(root)
    expect(runItems()).toEqual([])
  })

  it('clears the run when the pointer goes down outside a list', () => {
    buildList()
    const root = document.querySelector<HTMLElement>('.ce-block__content') as HTMLElement
    const selector = new ListRunSelector()
    selector.attach(root)

    setRun(runOf(items()[0], items()[2]) as HTMLElement[])
    document
      .querySelector('.ce-paragraph')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    expect(runItems()).toEqual([])

    selector.detach(root)
  })

  it('ignores a secondary button and a shift-click without an anchor', () => {
    buildList()
    const root = document.querySelector<HTMLElement>('.ce-block__content') as HTMLElement
    const selector = new ListRunSelector()
    selector.attach(root)

    contentOfIndex(0).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 }))
    expect(selector.anchor).toBeNull()

    contentOfIndex(2).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, shiftKey: true }))
    expect(runItems()).toEqual([])
    // A shift-click with no anchor still becomes the anchor.
    expect(selector.anchor).toBe(items()[2])

    selector.detach(root)
  })
})

describe('execCommand fan-out', () => {
  it('applies a plain toggle once per item of the live run', () => {
    buildList()
    const original = vi.fn().mockReturnValue(true)
    document.execCommand = original
    const uninstall = installExecCommandFanOut()

    const run = runOf(items()[0], items()[2]) as HTMLElement[]
    setRun(run)
    const applied = document.execCommand('bold')

    expect(applied).toBe(true)
    expect(original).toHaveBeenCalledTimes(3)
    // The run is selected again afterwards, not left on the last item.
    const range = currentRange() as Range
    expect(rangeCoversItems(range, run)).toBe(true)

    uninstall()
    expect(document.execCommand).toBe(original)
  })

  it('passes through when there is no run, and for commands it must not touch', () => {
    buildList()
    const original = vi.fn().mockReturnValue(true)
    document.execCommand = original
    const uninstall = installExecCommandFanOut()

    document.execCommand('bold')
    expect(original).toHaveBeenCalledTimes(1)

    const run = runOf(items()[0], items()[2]) as HTMLElement[]
    setRun(run)
    document.execCommand('createLink', false, 'https://example.com')
    // The link tool owns its own selection state, so it is not fanned out.
    expect(original).toHaveBeenCalledTimes(2)
    expect(original).toHaveBeenLastCalledWith('createLink', false, 'https://example.com')

    // A run that no longer matches the selection is left alone too.
    window.getSelection()?.removeAllRanges()
    document.execCommand('bold')
    expect(original).toHaveBeenCalledTimes(3)

    uninstall()
  })

  it('restores the browser command when the last editor unmounts', () => {
    buildList()
    const original = vi.fn().mockReturnValue(true)
    document.execCommand = original

    const first = installExecCommandFanOut()
    const second = installExecCommandFanOut()
    expect(document.execCommand).not.toBe(original)

    first()
    // Still patched: the second editor is mounted.
    expect(document.execCommand).not.toBe(original)
    second()
    expect(document.execCommand).toBe(original)
  })
})
