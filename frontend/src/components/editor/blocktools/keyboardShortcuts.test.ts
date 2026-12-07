import { describe, expect, it } from 'vitest'

import { blockStyleShortcutFor, blockStyleTarget } from './blockStyleShortcuts'
import { isTabKey } from './keyboard'
import { markdownShortcutData, markdownShortcutFor } from './markdownShortcuts'

function key(key: string, init: Partial<KeyboardEvent> & { code?: string; keyCode?: number } = {}) {
  return {
    key,
    code: init.code,
    keyCode: init.keyCode,
    metaKey: init.metaKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    shiftKey: init.shiftKey ?? false,
    altKey: init.altKey ?? false,
    isComposing: init.isComposing ?? false,
  }
}

describe('isTabKey', () => {
  it('recognizes Tab and the Linux Shift+Tab key', () => {
    expect(isTabKey(key('Tab'))).toBe(true)
    expect(isTabKey(key('ISO_Left_Tab'))).toBe(true)
    expect(isTabKey(key('Unidentified', { code: 'Tab' }))).toBe(true)
    expect(isTabKey(key('Unidentified', { keyCode: 9 }))).toBe(true)
  })

  it('ignores other keys', () => {
    expect(isTabKey(key('Enter'))).toBe(false)
    expect(isTabKey(key('Space'))).toBe(false)
  })
})

describe('markdownShortcutFor', () => {
  it('maps Confluence/Docmost markers to blocks', () => {
    expect(markdownShortcutFor('#')).toEqual({ type: 'header', level: 1 })
    expect(markdownShortcutFor('##')).toEqual({ type: 'header', level: 2 })
    expect(markdownShortcutFor('###')).toEqual({ type: 'header', level: 3 })
    expect(markdownShortcutFor('-')).toEqual({ type: 'list-item', marker: 'bullet' })
    expect(markdownShortcutFor('*')).toEqual({ type: 'list-item', marker: 'bullet' })
    expect(markdownShortcutFor('1.')).toEqual({ type: 'list-item', marker: 'ordered' })
    expect(markdownShortcutFor('[]')).toEqual({ type: 'list-item', marker: 'check' })
    expect(markdownShortcutFor('[ ]')).toEqual({ type: 'list-item', marker: 'check' })
    expect(markdownShortcutFor('>>')).toEqual({ type: 'list-item', marker: 'toggle' })
    expect(markdownShortcutFor('>')).toEqual({ type: 'quote' })
    expect(markdownShortcutFor('```')).toEqual({ type: 'code' })
    expect(markdownShortcutFor('---')).toEqual({ type: 'delimiter' })
  })

  it('leaves ordinary text and deeper headings alone', () => {
    expect(markdownShortcutFor('')).toBeNull()
    expect(markdownShortcutFor('####')).toBeNull()
    expect(markdownShortcutFor('- item')).toBeNull()
    expect(markdownShortcutFor('2.')).toBeNull()
  })

  it('builds the tool data for each shortcut', () => {
    expect(markdownShortcutData({ type: 'header', level: 2 })).toEqual({
      type: 'header',
      data: { text: '', level: 2 },
    })
    expect(markdownShortcutData({ type: 'list-item', marker: 'check' })).toEqual({
      type: 'list-item',
      data: { marker: 'check', depth: 0, content: '' },
    })
    expect(markdownShortcutData({ type: 'code' })).toEqual({ type: 'code', data: { code: '', lang: '' } })
    expect(markdownShortcutData({ type: 'delimiter' })).toEqual({ type: 'delimiter', data: {} })
  })
})

describe('blockStyleShortcutFor', () => {
  it('maps Ctrl/Cmd+Alt+0..3 to paragraph and headings 1-3', () => {
    expect(blockStyleShortcutFor(key('0', { ctrlKey: true, altKey: true }))).toBe('paragraph')
    expect(blockStyleShortcutFor(key('1', { metaKey: true, altKey: true }))).toBe('h1')
    expect(blockStyleShortcutFor(key('2', { ctrlKey: true, altKey: true }))).toBe('h2')
    expect(blockStyleShortcutFor(key('3', { ctrlKey: true, altKey: true }))).toBe('h3')
  })

  it('maps the list and quote chords used by Confluence and Docmost', () => {
    expect(blockStyleShortcutFor(key('7', { ctrlKey: true, shiftKey: true }))).toBe('ordered-list')
    expect(blockStyleShortcutFor(key('8', { metaKey: true, shiftKey: true }))).toBe('bullet-list')
    expect(blockStyleShortcutFor(key('9', { ctrlKey: true, shiftKey: true }))).toBe('check-list')
    expect(blockStyleShortcutFor(key('b', { metaKey: true, shiftKey: true }))).toBe('quote')
    expect(blockStyleShortcutFor(key('c', { metaKey: true, altKey: true }))).toBe('code')
  })

  it('reads the physical key when Shift changes the character', () => {
    // US layout: Shift+7 is `&`, but the chord still means ordered list.
    expect(blockStyleShortcutFor(key('&', { ctrlKey: true, shiftKey: true, code: 'Digit7' }))).toBe('ordered-list')
    expect(blockStyleShortcutFor(key('*', { metaKey: true, shiftKey: true, code: 'Digit8' }))).toBe('bullet-list')
    expect(blockStyleShortcutFor(key('(', { metaKey: true, shiftKey: true, code: 'Digit9' }))).toBe('check-list')
    // AltGr layouts can turn Ctrl+Alt+C into `©` while the physical key is C.
    expect(blockStyleShortcutFor(key('©', { ctrlKey: true, altKey: true, code: 'KeyC' }))).toBe('code')
  })

  it('requires a modifier and ignores unrelated chords', () => {
    expect(blockStyleShortcutFor(key('1', { altKey: true }))).toBeNull()
    expect(blockStyleShortcutFor(key('1', { ctrlKey: true }))).toBeNull()
    expect(blockStyleShortcutFor(key('s', { ctrlKey: true, shiftKey: true }))).toBeNull()
    expect(blockStyleShortcutFor(key('1', { ctrlKey: true, altKey: true, isComposing: true }))).toBeNull()
  })

  it('builds conversion targets, carrying list depth', () => {
    expect(blockStyleTarget('h2')).toEqual({ type: 'header', data: { level: 2 } })
    expect(blockStyleTarget('paragraph')).toEqual({ type: 'paragraph', data: {} })
    expect(blockStyleTarget('bullet-list', 2)).toEqual({
      type: 'list-item',
      data: { marker: 'bullet', depth: 2 },
    })
    expect(blockStyleTarget('quote')).toEqual({ type: 'quote', data: { caption: '' } })
    expect(blockStyleTarget('code')).toEqual({ type: 'code', data: { lang: '' } })
  })
})
