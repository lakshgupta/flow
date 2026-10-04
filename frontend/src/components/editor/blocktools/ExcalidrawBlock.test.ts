import { describe, expect, it } from 'vitest'

import { setEnvelopeTitle } from './ExcalidrawBlock'

const SCENE = JSON.stringify({
  type: 'excalidraw',
  version: 2,
  source: 'flow',
  elements: [{ id: 'rect1' }, { id: 'rect2' }],
  appState: { viewBackgroundColor: '#ffffff' },
  files: {},
})

function parse(text: string): Record<string, unknown> {
  return JSON.parse(text) as Record<string, unknown>
}

describe('setEnvelopeTitle', () => {
  it('adds flowTitle without disturbing the rest of the envelope', () => {
    const titled = parse(setEnvelopeTitle(SCENE, 'Retry budget'))
    expect(titled.flowTitle).toBe('Retry budget')
    expect(titled.elements).toEqual([{ id: 'rect1' }, { id: 'rect2' }])
    expect(titled.appState).toEqual({ viewBackgroundColor: '#ffffff' })
    expect(titled.type).toBe('excalidraw')
  })

  it('replaces an existing title in place', () => {
    const once = setEnvelopeTitle(SCENE, 'First')
    const twice = parse(setEnvelopeTitle(once, 'Second'))
    expect(twice.flowTitle).toBe('Second')
    expect(twice.elements).toEqual([{ id: 'rect1' }, { id: 'rect2' }])
  })

  it('deletes the key when the title is cleared, rather than storing an empty string', () => {
    const titled = setEnvelopeTitle(SCENE, 'Retry budget')
    const cleared = parse(setEnvelopeTitle(titled, ''))
    expect('flowTitle' in cleared).toBe(false)
    expect(cleared.elements).toEqual([{ id: 'rect1' }, { id: 'rect2' }])
  })

  it('collapses whitespace in the title', () => {
    expect(parse(setEnvelopeTitle(SCENE, '  Retry\n\tbudget ')).flowTitle).toBe('Retry budget')
  })

  it('titles a block that has no scene yet', () => {
    const titled = parse(setEnvelopeTitle('', 'Sketch'))
    expect(titled).toEqual({ flowTitle: 'Sketch' })
    // Clearing that title returns the block to the empty state it started in.
    expect(setEnvelopeTitle(setEnvelopeTitle('', 'Sketch'), '')).toBe('')
  })

  it('never writes into content it cannot read', () => {
    for (const corrupt of ['{not json', 'null', '[]', '42', '"text"']) {
      expect(setEnvelopeTitle(corrupt, 'Retry budget')).toBe(corrupt)
    }
  })
})
