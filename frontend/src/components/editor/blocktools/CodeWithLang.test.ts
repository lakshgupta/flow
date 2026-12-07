import { afterEach, describe, expect, it, vi } from 'vitest'
import type { API } from '@editorjs/editorjs'

import { CODE_INDENT, CodeWithLang, indentCodeText, outdentCodeText } from './CodeWithLang'
import { codeLanguageLabel, highlightCode, normalizeCodeLanguage } from './codeHighlight'

const api = {} as API

function renderTool(data: Partial<{ code: string; lang: string }> = {}) {
  const tool = new CodeWithLang({ data, api })
  const holder = tool.render()
  const textarea = holder.querySelector('textarea')
  const highlight = holder.querySelector('.flow-code-highlight code')
  const select = holder.querySelector<HTMLSelectElement>('.flow-code-block-lang')
  const gutter = holder.querySelector('.flow-code-gutter')
  const copy = holder.querySelector<HTMLButtonElement>('.flow-code-block-copy')
  if (textarea === null || highlight === null || select === null || gutter === null || copy === null) {
    throw new Error('code block did not render its editor')
  }
  return { tool, holder, textarea, highlight, select, gutter, copy }
}

describe('CodeWithLang', () => {
  it('declares line breaks so Enter inserts a newline instead of splitting the block', () => {
    expect(CodeWithLang.enableLineBreaks).toBe(true)
  })

  it('renders the stored code into a highlighted layer', () => {
    const { holder, textarea, highlight } = renderTool({ code: 'const answer = 42', lang: 'js' })
    expect(holder.classList.contains('flow-code-block')).toBe(true)
    expect(textarea.value).toBe('const answer = 42')
    expect(highlight.className).toBe('language-javascript')
    expect(highlight.innerHTML).toContain('token keyword')
    expect(highlight.innerHTML).toContain('token number')
  })

  it('keeps the highlight layer in sync with typing and saves the text', () => {
    const { tool, textarea, highlight } = renderTool({ code: '', lang: 'go' })
    textarea.value = 'func main() {\n\tprintln("hi")\n}'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))

    expect(highlight.textContent).toBe(textarea.value)
    expect(highlight.innerHTML).toContain('token keyword')
    expect(textarea.rows).toBe(3)
    expect(tool.save()).toEqual({ code: textarea.value, lang: 'go' })
  })

  it('numbers every source line and follows edits', () => {
    const { textarea, gutter } = renderTool({ code: 'one\ntwo', lang: 'text' })
    expect(gutter.textContent).toBe('1\n2')

    textarea.value = 'one\ntwo\nthree\nfour'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    expect(gutter.textContent).toBe('1\n2\n3\n4')
    expect(textarea.rows).toBe(4)

    textarea.value = ''
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    expect(gutter.textContent).toBe('1')
    expect(textarea.rows).toBe(3)
  })

  it('indents the caret line with one indent level', () => {
    expect(indentCodeText('const a = 1', 0, 0)).toEqual({
      value: `${CODE_INDENT}const a = 1`,
      start: 2,
      end: 2,
    })
    // A caret in the middle of a line keeps its place after the new indent.
    expect(indentCodeText('line', 2, 2)).toEqual({ value: '  line', start: 4, end: 4 })
  })

  it('indents every line the selection touches, not the line after it', () => {
    expect(indentCodeText('one\ntwo\nthree', 1, 5)).toEqual({
      value: '  one\n  two\nthree',
      start: 3,
      end: 9,
    })
    // Ending exactly at a line start leaves that next line alone; a selection
    // that began at column 0 still begins at column 0 after the indent.
    expect(indentCodeText('one\ntwo', 0, 4)).toEqual({
      value: '  one\ntwo',
      start: 0,
      end: 6,
    })
  })

  it('outdents a tab or up to two spaces per line and keeps the caret in range', () => {
    expect(outdentCodeText('  one', 0, 0)).toEqual({ value: 'one', start: 0, end: 0 })
    expect(outdentCodeText('  one', 1, 1)).toEqual({ value: 'one', start: 0, end: 0 })
    expect(outdentCodeText('\tone', 4, 4)).toEqual({ value: 'one', start: 3, end: 3 })
    expect(outdentCodeText(' one', 0, 0)).toEqual({ value: 'one', start: 0, end: 0 })
    expect(outdentCodeText('no indent', 0, 0)).toEqual({ value: 'no indent', start: 0, end: 0 })
    expect(outdentCodeText('    one\n  two\nthree', 0, 20)).toEqual({
      value: '  one\ntwo\nthree',
      start: 0,
      end: 16,
    })
  })

  it('handles Tab and Shift+Tab in the textarea without the block seeing them', () => {
    const { tool, textarea, holder } = renderTool({ code: 'one\ntwo', lang: 'text' })
    let blockSawKey = 0
    holder.addEventListener('keydown', () => {
      blockSawKey += 1
    })

    textarea.focus()
    textarea.setSelectionRange(0, 0)
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    expect(textarea.dispatchEvent(tab)).toBe(false)
    expect(tab.defaultPrevented).toBe(true)
    expect(textarea.value).toBe('  one\ntwo')
    expect(textarea.selectionStart).toBe(2)
    expect(tool.save().code).toBe('  one\ntwo')
    expect(blockSawKey).toBe(0)

    textarea.setSelectionRange(2, 2)
    const shiftTab = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    expect(textarea.dispatchEvent(shiftTab)).toBe(false)
    expect(textarea.value).toBe('one\ntwo')
    expect(textarea.selectionStart).toBe(0)
    expect(tool.save().code).toBe('one\ntwo')
  })

  it('copies the whole source from the copy button', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const { copy } = renderTool({ code: 'SELECT 1;\nSELECT 2;', lang: 'sql' })

    copy.click()
    await vi.waitFor(() => expect(copy.textContent).toBe('Copied'))
    expect(writeText).toHaveBeenCalledWith('SELECT 1;\nSELECT 2;')
    expect(copy.dataset['state']).toBe('copied')
  })

  it('changes language from the picker and saves it', () => {
    const { tool, highlight, select } = renderTool({ code: 'SELECT 1;', lang: 'text' })
    select.value = 'sql'
    select.dispatchEvent(new Event('change', { bubbles: true }))

    expect(highlight.className).toBe('language-sql')
    expect(highlight.innerHTML).toContain('token keyword')
    expect(tool.save()).toEqual({ code: 'SELECT 1;', lang: 'sql' })
  })

  it('preserves and displays a fence language the picker does not know', () => {
    const { select, highlight } = renderTool({ code: 'main = putStrLn "hi"', lang: 'haskell' })
    expect(select.value).toBe('haskell')
    expect(Array.from(select.options).map((option) => option.value)).toContain('haskell')
    // Unknown grammars fall back to escaped text, never to broken markup.
    expect(highlight.textContent).toBe('main = putStrLn "hi"')
  })
})

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard')
})

describe('codeHighlight', () => {
  it('maps fence aliases to Prism grammars', () => {
    expect(normalizeCodeLanguage('ts')).toBe('typescript')
    expect(normalizeCodeLanguage('sh')).toBe('bash')
    expect(normalizeCodeLanguage('yml')).toBe('yaml')
    expect(normalizeCodeLanguage('html')).toBe('markup')
    expect(normalizeCodeLanguage('')).toBe('text')
    expect(normalizeCodeLanguage('haskell')).toBe('text')
  })

  it('escapes plain text and unknown languages', () => {
    expect(highlightCode('<b>x</b>', 'none')).toBe('&lt;b&gt;x&lt;/b&gt;')
    expect(highlightCode('<b>x</b>', 'text')).toBe('&lt;b&gt;x&lt;/b&gt;')
  })

  it('labels known, aliased and custom languages', () => {
    expect(codeLanguageLabel('ts')).toBe('TypeScript')
    expect(codeLanguageLabel('')).toBe('Plain text')
    expect(codeLanguageLabel('haskell')).toBe('haskell')
  })
})
