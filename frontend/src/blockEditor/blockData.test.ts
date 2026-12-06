import { describe, expect, it } from 'vitest'

import { cloneBlocks } from './blockData'
import type { FlowBlock } from './markdownCodec'

function sampleBlocks(): FlowBlock[] {
  return [
    {
      type: 'nested-list',
      data: {
        style: 'unordered',
        items: [{ content: 'Parent', items: [{ content: 'Child', items: [] }] }],
      },
    },
    { type: 'paragraph', data: { text: 'Plain' } },
  ]
}

describe('cloneBlocks', () => {
  it('returns equal values', () => {
    expect(cloneBlocks(sampleBlocks())).toEqual(sampleBlocks())
  })

  it('shares no objects or arrays with the source', () => {
    const source = sampleBlocks()
    const clone = cloneBlocks(source)

    expect(clone).not.toBe(source)
    expect(clone[0]).not.toBe(source[0])
    expect(clone[0].data).not.toBe(source[0].data)
    expect(clone[0].data.items).not.toBe(source[0].data.items)

    const cloneItems = clone[0].data.items as Array<{ content: string; items: unknown[] }>
    const sourceItems = source[0].data.items as Array<{ content: string; items: unknown[] }>
    expect(cloneItems[0]).not.toBe(sourceItems[0])
    expect(cloneItems[0].items[0]).not.toBe(sourceItems[0].items[0])
  })

  it('keeps mutations on one side away from the other', () => {
    const source = sampleBlocks()
    const clone = cloneBlocks(source)

    const cloneItems = clone[0].data.items as Array<{ content: string; items: unknown[] }>
    cloneItems[0].content = 'Renamed by the editor'
    clone[0].data.style = 'ordered'
    ;(cloneItems[0].items[0] as { content: string }).content = 'Changed child'

    expect(source).toEqual(sampleBlocks())
  })

  it('copies an empty document to a new array', () => {
    const source: FlowBlock[] = []
    const clone = cloneBlocks(source)

    expect(clone).toEqual([])
    expect(clone).not.toBe(source)
  })
})
