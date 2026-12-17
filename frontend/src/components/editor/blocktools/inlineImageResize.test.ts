import { describe, expect, it, vi } from 'vitest'

import {
  applyInlineImageWidth,
  InlineImageResize,
  placeCaretBeside,
  readInlineImageWidth,
} from './inlineImageResize'

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

/**
 * One list item holding a picture in its text, with a size jsdom cannot compute:
 * a 600px text column and a 300px picture 20px into it.
 */
function setup() {
  document.body.innerHTML = ''
  const holder = document.createElement('div')
  const block = document.createElement('div')
  block.className = 'ce-block'
  const content = document.createElement('div')
  content.className = 'ce-block__content'
  const item = document.createElement('div')
  item.className = 'flow-list-item'
  const text = document.createElement('div')
  text.className = 'flow-list-item-text'
  // jsdom does not reflect the `contentEditable` property; the attribute is
  // what the browser sets and what the module looks for.
  text.setAttribute('contenteditable', 'true')
  const image = document.createElement('img')
  image.setAttribute('src', '/pic.png')
  image.setAttribute('alt', 'pic')
  text.appendChild(image)
  item.appendChild(text)
  content.appendChild(item)
  block.appendChild(content)
  holder.appendChild(block)
  document.body.appendChild(holder)

  Object.defineProperty(text, 'clientWidth', { value: 600, configurable: true })
  text.getBoundingClientRect = () => rect(0, 0, 600, 200)
  content.getBoundingClientRect = () => rect(0, 0, 600, 200)
  image.getBoundingClientRect = () => rect(20, 10, 300, 120)

  return { holder, content, text, image }
}

function pointer(type: string, target: EventTarget, init: MouseEventInit = {}): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }))
}

function gripOf(content: HTMLElement): HTMLElement {
  const grip = content.querySelector<HTMLElement>('.flow-inline-image-resize')
  if (grip === null) throw new Error('the grip was not rendered')
  return grip
}

describe('applyInlineImageWidth', () => {
  it('writes a percentage and clears it for the picture’s own size', () => {
    const image = document.createElement('img')

    applyInlineImageWidth(image, 45)
    expect(image.style.width).toBe('45%')
    expect(readInlineImageWidth(image)).toBe(45)

    applyInlineImageWidth(image, 4)
    expect(image.style.width).toBe('15%')

    applyInlineImageWidth(image, 0)
    expect(image.style.width).toBe('')
    expect(readInlineImageWidth(image)).toBe(0)
  })
})

describe('InlineImageResize', () => {
  it('shows the grip on the picture’s bottom-right corner', () => {
    const { holder, content, image } = setup()
    const resize = new InlineImageResize(holder)

    pointer('pointermove', image, { clientX: 100, clientY: 40 })

    const grip = gripOf(content)
    expect(grip.dataset.visible).toBe('true')
    // 20 + 300 wide, 10 + 120 tall, less the grip's own 22px square.
    expect(grip.style.left).toBe('298px')
    expect(grip.style.top).toBe('108px')

    resize.destroy()
    expect(content.querySelector('.flow-inline-image-resize')).toBeNull()
  })

  it('hides the grip when the pointer leaves the picture', () => {
    const { holder, content, text, image } = setup()
    const resize = new InlineImageResize(holder)

    pointer('pointermove', image)
    pointer('pointermove', text)

    expect(gripOf(content).dataset.visible).toBe('false')
    resize.destroy()
  })

  it('drags the width and tells the block once that its text changed', () => {
    const { holder, content, text, image } = setup()
    const resize = new InlineImageResize(holder)
    const onInput = vi.fn()
    text.addEventListener('input', onInput)

    pointer('pointermove', image)
    const grip = gripOf(content)
    pointer('pointerdown', grip, { clientX: 300, button: 0 })
    pointer('pointermove', document.body, { clientX: 360 })
    expect(image.style.width).toBe('60%')

    pointer('pointerup', document.body, { clientX: 360 })
    expect(onInput).toHaveBeenCalledTimes(1)
    expect(readInlineImageWidth(image)).toBe(60)

    resize.destroy()
  })

  it('resizes from the keyboard and returns to the own size on double-click', () => {
    const { holder, content, image } = setup()
    const resize = new InlineImageResize(holder)

    pointer('pointermove', image)
    const grip = gripOf(content)
    // 300px of a 600px column is 50%; one step right is 55%.
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(image.style.width).toBe('55%')

    grip.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(image.style.width).toBe('')
    expect(readInlineImageWidth(image)).toBe(0)

    resize.destroy()
  })

  it('puts the caret on the side of the picture that was clicked', () => {
    const { holder, text, image } = setup()
    const resize = new InlineImageResize(holder)

    // The picture spans 20–320; the left half is in front of it.
    pointer('pointerdown', image, { clientX: 60, clientY: 40, button: 0 })
    const left = window.getSelection()?.getRangeAt(0)
    expect(left?.startContainer).toBe(text)
    expect(left?.startOffset).toBe(0)

    pointer('pointerdown', image, { clientX: 300, clientY: 40, button: 0 })
    const right = window.getSelection()?.getRangeAt(0)
    expect(right?.startContainer).toBe(text)
    expect(right?.startOffset).toBe(1)

    resize.destroy()
  })

  it('places the caret before or after a picture on request', () => {
    const { text, image } = setup()

    placeCaretBeside(image, false)
    expect(window.getSelection()?.getRangeAt(0).startOffset).toBe(0)

    placeCaretBeside(image, true)
    expect(window.getSelection()?.getRangeAt(0).startOffset).toBe(1)
    expect(text.contains(window.getSelection()?.anchorNode ?? null)).toBe(true)
  })

  it('leaves a picture that is not inside text alone', () => {
    const { holder, content } = setup()
    const resize = new InlineImageResize(holder)

    const loose = document.createElement('img')
    content.appendChild(loose)
    pointer('pointermove', loose)

    expect(content.querySelector('.flow-inline-image-resize')).toBeNull()
    resize.destroy()
  })
})
