import { describe, expect, it, vi } from 'vitest'
import type { BlockAPI } from '@editorjs/editorjs'

import {
  applyImageWidth,
  applyImageLayout,
  ImageResizeTune,
  MAX_IMAGE_WIDTH,
  MIN_IMAGE_WIDTH,
  normalizeImageWidth,
  readImageAlign,
  readImageWidth,
} from './ImageResizeTune'

function imageTool(): { root: HTMLElement; media: HTMLImageElement } {
  const root = document.createElement('div')
  root.className = 'image-tool image-tool--filled'
  const container = document.createElement('div')
  container.className = 'image-tool__image'
  const media = document.createElement('img')
  media.className = 'image-tool__image-picture'
  container.appendChild(media)
  root.appendChild(container)
  document.body.appendChild(root)
  return { root, media }
}

function blockStub(): BlockAPI {
  return { dispatchChange: vi.fn() } as unknown as BlockAPI
}

describe('normalizeImageWidth', () => {
  it('treats missing or zero as natural size and clamps the rest', () => {
    expect(normalizeImageWidth(undefined)).toBe(0)
    expect(normalizeImageWidth('nope')).toBe(0)
    expect(normalizeImageWidth(-20)).toBe(0)
    expect(normalizeImageWidth(0)).toBe(0)
    expect(normalizeImageWidth(3)).toBe(MIN_IMAGE_WIDTH)
    expect(normalizeImageWidth(59.6)).toBe(60)
    expect(normalizeImageWidth(250)).toBe(MAX_IMAGE_WIDTH)
  })
})

describe('applyImageWidth', () => {
  it('sizes the media element and records the level on the tool', () => {
    const { root, media } = imageTool()

    applyImageWidth(root, 45)
    expect(media.style.width).toBe('45%')
    expect(root.dataset.flowImageWidth).toBe('45')
    expect(readImageWidth(root)).toBe(45)

    applyImageWidth(root, 0)
    expect(media.style.width).toBe('')
    expect(readImageWidth(root)).toBe(0)
  })
})

describe('ImageResizeTune', () => {
  it('applies the stored width and adds one corner grip on render', () => {
    const { root, media } = imageTool()
    const tune = new ImageResizeTune({ block: blockStub(), data: { width: 60 } })

    expect(tune.wrap(root)).toBe(root)
    expect(media.style.width).toBe('60%')

    // A later render pass reuses the grip instead of stacking another one.
    tune.wrap(root)
    expect(root.querySelectorAll('.flow-image-resize')).toHaveLength(1)
  })

  it('applies the stored alignment on render', () => {
    const { root, media } = imageTool()
    const tune = new ImageResizeTune({ block: blockStub(), data: { width: 60, align: 'center' } })
    tune.wrap(root)

    expect(media.style.width).toBe('60%')
    expect(media.style.marginLeft).toBe('auto')
    expect(media.style.marginRight).toBe('auto')
    expect(readImageAlign(root)).toBe('center')
  })

  it('saves the rendered width and alignment rather than the constructed ones', () => {
    const { root } = imageTool()
    const tune = new ImageResizeTune({ block: blockStub(), data: { width: 25 } })
    tune.wrap(root)

    applyImageLayout(root, 80, 'center')
    expect(tune.save()).toEqual({ width: 80, align: 'center' })
  })

  it('offers the alignment rows for every image and a reset row only when resized', () => {
    const { root, media } = imageTool()
    const tune = new ImageResizeTune({ block: blockStub() })
    tune.wrap(root)

    expect(tune.render().map((row) => row.title)).toEqual(['Align left', 'Align center', 'Full width'])

    const fullWidth = tune.render()[2]
    fullWidth.onActivate()
    expect(media.style.width).toBe('100%')
    expect(readImageAlign(root)).toBe('full')

    tune.render()[1].onActivate()
    expect(media.style.width).toBe('')
    expect(media.style.marginLeft).toBe('auto')
    expect(readImageAlign(root)).toBe('center')
  })

  it('resets a dragged width while keeping the alignment', () => {
    const block = blockStub()
    const { root, media } = imageTool()
    const tune = new ImageResizeTune({ block, data: { width: 40, align: 'center' } })
    tune.wrap(root)

    const rows = tune.render()
    expect(rows.map((row) => row.title)).toEqual([
      'Align left',
      'Align center',
      'Full width',
      'Reset image size',
    ])

    rows[3].onActivate()
    expect(media.style.width).toBe('')
    expect(readImageAlign(root)).toBe('center')
    expect(tune.render().map((row) => row.title)).toEqual(['Align left', 'Align center', 'Full width'])
    expect(block.dispatchChange).toHaveBeenCalledTimes(1)
  })
})
