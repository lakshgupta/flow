import { describe, expect, it, vi } from 'vitest'

import { BlockCaretNavigation } from './blockCaretNavigation'

/** A rendered block whose content column holds `html`. */
function block(html: string): HTMLElement {
  const element = document.createElement('div')
  element.className = 'ce-block'
  const content = document.createElement('div')
  content.className = 'ce-block__content'
  content.innerHTML = html
  element.appendChild(content)
  return element
}

function mount() {
  document.body.innerHTML = ''
  const holder = document.createElement('div')
  holder.className = 'codex-editor'
  const first = block('<div class="ce-paragraph" contenteditable="true"></div>')
  const image = block('<div class="image-tool">pic</div>')
  const last = block('<div class="ce-paragraph" contenteditable="true"></div>')
  ;[first, last].forEach((element) => {
    const paragraph = element.querySelector<HTMLElement>('.ce-paragraph')
    if (paragraph !== null) paragraph.textContent = element === first ? 'alpha' : 'omega'
  })
  holder.append(first, image, last)
  document.body.appendChild(holder)

  const deleteBlock = vi.fn((index: number) => {
    if (index === 1) image.remove()
  })
  const host = { caretTo: vi.fn(), deleteBlock, indentBlock: vi.fn(), insertTextBlock: vi.fn() }
  const navigation = new BlockCaretNavigation(holder, host)
  return { holder, first, image, last, host, navigation }
}

function caretAt(element: HTMLElement, offset: number, fromEnd = false): void {
  element.focus()
  const node = element.firstChild ?? element
  const range = document.createRange()
  range.setStart(node, fromEnd ? (node.textContent ?? '').length : offset)
  range.collapse(true)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function pressKey(target: HTMLElement, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

function paragraphOf(blockElement: HTMLElement): HTMLElement {
  const paragraph = blockElement.querySelector<HTMLElement>('.ce-paragraph')
  if (paragraph === null) throw new Error('missing paragraph')
  return paragraph
}

describe('BlockCaretNavigation', () => {
  it('selects the image when Down leaves the last line of the block above', () => {
    const { first, image } = mount()
    caretAt(paragraphOf(first), 0, true)

    const event = pressKey(paragraphOf(first), 'ArrowDown')

    expect(event.defaultPrevented).toBe(true)
    expect(image.classList.contains('flow-block-selected')).toBe(true)
    expect(document.activeElement).toBe(image)
  })

  it('leaves a pointerdown alone inside a surface that owns the pointer', () => {
    const { holder } = mount()
    const pdf = block('<div data-flow-own-pointer="true"><span class="flow-pdf-text-layer"><span>words</span></span></div>')
    holder.appendChild(pdf)
    const words = pdf.querySelector<HTMLElement>('.flow-pdf-text-layer span')
    if (words === null) throw new Error('missing text layer')

    words.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))

    // Selecting the block here focused it and cancelled the text selection the
    // PDF reader was making.
    expect(pdf.classList.contains('flow-block-selected')).toBe(false)
    expect(document.querySelector('.flow-block-delete')).toBeNull()
  })

  it('leaves Down alone in the middle of a line', () => {
    const { first, image } = mount()
    caretAt(paragraphOf(first), 1)

    const event = pressKey(paragraphOf(first), 'ArrowDown')

    expect(event.defaultPrevented).toBe(false)
    expect(image.classList.contains('flow-block-selected')).toBe(false)
  })

  it('selects the image when Up leaves the first line of the block below', () => {
    const { last, image } = mount()
    caretAt(paragraphOf(last), 0)

    pressKey(paragraphOf(last), 'ArrowUp')

    expect(image.classList.contains('flow-block-selected')).toBe(true)
  })

  it('moves from a selected image into the block under it', () => {
    const { first, image, host } = mount()
    caretAt(paragraphOf(first), 0, true)
    pressKey(paragraphOf(first), 'ArrowDown')

    const event = pressKey(image, 'ArrowDown')

    expect(event.defaultPrevented).toBe(true)
    expect(host.caretTo).toHaveBeenCalledWith(2, 'start')
    expect(image.classList.contains('flow-block-selected')).toBe(false)
  })

  it('removes the selected image with Backspace', () => {
    const { first, image, host } = mount()
    caretAt(paragraphOf(first), 0, true)
    pressKey(paragraphOf(first), 'ArrowDown')

    pressKey(image, 'Backspace')

    expect(host.deleteBlock).toHaveBeenCalledWith(1)
  })

  it('indents and outdents a selected image with Tab and Shift+Tab', () => {
    const { first, image, host } = mount()
    caretAt(paragraphOf(first), 0, true)
    pressKey(paragraphOf(first), 'ArrowDown')

    const indent = pressKey(image, 'Tab')
    expect(indent.defaultPrevented).toBe(true)
    expect(host.indentBlock).toHaveBeenCalledWith(1, 1)

    pressKey(image, 'Tab', { shiftKey: true })
    expect(host.indentBlock).toHaveBeenCalledWith(1, -1)
  })

  it('leaves a click on a control inside a text-less block to that control', () => {
    const { holder } = mount()
    const command = block('<div class="flow-command-block"><button type="button" class="flow-command-block-run">Run</button></div>')
    holder.appendChild(command)
    const run = command.querySelector<HTMLElement>('.flow-command-block-run')
    if (run === null) throw new Error('missing run button')

    run.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))

    // Selecting the block here focused it and scrolled the pane between
    // pointerdown and click, so the click never reached the button.
    expect(command.classList.contains('flow-block-selected')).toBe(false)
    expect(document.activeElement).not.toBe(command)
  })

  it('selects an image when it is clicked', () => {
    const { image } = mount()
    image.dispatchEvent(new Event('pointerdown', { bubbles: true }))

    expect(image.classList.contains('flow-block-selected')).toBe(true)
    expect(document.activeElement).toBe(image)
  })

  it('selects an image block that also has a caption when its picture is clicked', () => {
    document.body.innerHTML = ''
    const holder = document.createElement('div')
    holder.className = 'codex-editor'
    const imageBlock = block('<div class="image-tool"><img src="pic.png" /><div class="image-tool__caption" contenteditable="true">caption</div></div>')
    holder.appendChild(imageBlock)
    document.body.appendChild(holder)
    const navigation = new BlockCaretNavigation(holder, {
      caretTo: vi.fn(),
      deleteBlock: vi.fn(),
      indentBlock: vi.fn(),
    })

    imageBlock.querySelector('img')?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(imageBlock.classList.contains('flow-block-selected')).toBe(true)

    // The caption is a text field: clicking it keeps the caret there.
    imageBlock.querySelector('.image-tool__caption')?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(imageBlock.classList.contains('flow-block-selected')).toBe(false)
    navigation.destroy()
  })

  it('keeps the caret when a picture inside text is clicked', () => {
    document.body.innerHTML = ''
    const holder = document.createElement('div')
    holder.className = 'codex-editor'
    const paragraph = block('<div class="ce-paragraph" contenteditable="true">text <img src="pic.png" /> more</div>')
    holder.appendChild(paragraph)
    document.body.appendChild(holder)
    const navigation = new BlockCaretNavigation(holder, { caretTo: vi.fn(), deleteBlock: vi.fn() })

    paragraph.querySelector('img')?.dispatchEvent(new Event('pointerdown', { bubbles: true }))

    expect(paragraph.classList.contains('flow-block-selected')).toBe(false)
    navigation.destroy()
  })

  it('focuses a block it is asked to, without touching a text block', () => {
    const { image, last, host, navigation } = mount()

    navigation.focusBlock(1)
    expect(image.classList.contains('flow-block-selected')).toBe(true)

    navigation.focusBlock(2)
    expect(image.classList.contains('flow-block-selected')).toBe(false)
    expect(host.caretTo).toHaveBeenCalledWith(2, 'start')
    expect(last.classList.contains('flow-block-selected')).toBe(false)
  })

  it('starts a text line above the image when a character is typed', () => {
    const { first, image, host } = mount()
    caretAt(paragraphOf(first), 0, true)
    pressKey(paragraphOf(first), 'ArrowDown')

    const event = pressKey(image, 'h')

    expect(event.defaultPrevented).toBe(true)
    expect(host.insertTextBlock).toHaveBeenCalledWith(1, 'before', 'h')
    expect(image.classList.contains('flow-block-selected')).toBe(false)
  })

  it('leaves modified keys alone on a selected image', () => {
    const { first, image, host } = mount()
    caretAt(paragraphOf(first), 0, true)
    pressKey(paragraphOf(first), 'ArrowDown')

    const event = pressKey(image, 'a', { ctrlKey: true })

    expect(event.defaultPrevented).toBe(false)
    expect(host.insertTextBlock).not.toHaveBeenCalled()
  })

  it('removes the image when Backspace is pressed at the start of the line below', () => {
    const { last, host } = mount()
    caretAt(paragraphOf(last), 0)

    const event = pressKey(paragraphOf(last), 'Backspace')

    expect(event.defaultPrevented).toBe(true)
    expect(host.deleteBlock).toHaveBeenCalledWith(1)
    expect(document.querySelector('.ce-block.flow-block-selected')).toBeNull()
  })

  it('shows a delete button on a selected image and removes the image with it', () => {
    const { image, host } = mount()
    image.dispatchEvent(new Event('pointerdown', { bubbles: true }))

    const button = image.querySelector<HTMLElement>('.flow-block-delete')
    expect(button).not.toBeNull()
    button?.dispatchEvent(new Event('click', { bubbles: true }))

    expect(host.deleteBlock).toHaveBeenCalledWith(1)
    expect(image.classList.contains('flow-block-selected')).toBe(false)
    expect(document.querySelector('.flow-block-delete')).toBeNull()
  })

  it('drops the selection when the pointer brings the caret back', () => {
    const { first, image, holder } = mount()
    caretAt(paragraphOf(first), 0, true)
    pressKey(paragraphOf(first), 'ArrowDown')
    expect(image.classList.contains('flow-block-selected')).toBe(true)

    holder.dispatchEvent(new Event('pointerdown', { bubbles: true }))

    expect(image.classList.contains('flow-block-selected')).toBe(false)
  })
})
