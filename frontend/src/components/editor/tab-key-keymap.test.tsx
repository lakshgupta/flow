import { createEditor } from 'prosekit/core'
import { TextSelection, type Selection } from 'prosekit/pm/state'
import { afterEach, describe, expect, it } from 'vitest'

import { defineEditorExtension } from './define-editor-extension'
import { markdownToHTML } from '../../richText'

const LIST_MARKDOWN = [
  'Intro text.',
  '',
  '- Alpha',
  '- Beta',
  '',
  'After text.',
].join('\n')

describe('Tab key indentation of list items', () => {
  const mounted: Array<ReturnType<typeof createEditor>> = []

  afterEach(() => {
    for (const editor of mounted) {
      editor.unmount()
    }
    mounted.length = 0
  })

  function mountEditor(markdown: string) {
    const editor = createEditor({
      extension: defineEditorExtension(),
      defaultContent: markdownToHTML(markdown) || undefined,
    })
    const dom = document.createElement('div')
    editor.mount(dom)
    mounted.push(editor)
    return editor
  }

  function setCaret(editor: ReturnType<typeof createEditor>, pos: number): void {
    const doc = editor.view.state.doc
    const selection: Selection = TextSelection.create(doc, pos, pos)
    editor.view.dispatch(editor.view.state.tr.setSelection(selection))
    editor.view.focus()
  }

  function pressKey(editor: ReturnType<typeof createEditor>, key: string, shift = false): boolean {
    const view = editor.view
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, shiftKey: shift })
    return view.someProp('handleKeyDown', (fn) => fn(view, event)) ?? false
  }

  // Position of the caret right before the given exact text in the document.
  function caretBeforeText(editor: ReturnType<typeof createEditor>, text: string): number {
    let found: number | null = null
    editor.view.state.doc.descendants((node, pos) => {
      if (found === null && node.isText && node.text === text) {
        found = pos
      }
    })
    if (found === null) {
      throw new Error(`document has no text "${text}"`)
    }
    return found
  }

  // Depth of the innermost block ancestor chain for the node holding `text`:
  // the number of ancestors between the text's parent block and the doc.
  function nestingDepthOfText(editor: ReturnType<typeof createEditor>, text: string): number {
    const pos = caretBeforeText(editor, text)
    const $pos = editor.view.state.doc.resolve(pos)
    return $pos.depth
  }

  it('indents the list item when Tab is pressed inside a list', () => {
    const editor = mountEditor(LIST_MARKDOWN)
    setCaret(editor, caretBeforeText(editor, 'Beta'))
    const textBefore = editor.view.state.doc.textContent
    const depthBefore = nestingDepthOfText(editor, 'Beta')

    const handled = pressKey(editor, 'Tab')

    expect(handled).toBe(true)
    // The item was indented: its nesting depth increased, the text is intact.
    expect(nestingDepthOfText(editor, 'Beta')).toBeGreaterThan(depthBefore)
    expect(editor.view.state.doc.textContent).toBe(textBefore)
  })

  it('dedents the list item when Shift-Tab is pressed inside a list', () => {
    const editor = mountEditor(LIST_MARKDOWN)
    setCaret(editor, caretBeforeText(editor, 'Beta'))
    // First indent twice so there is room to dedent.
    pressKey(editor, 'Tab')
    const depthAfterIndent = nestingDepthOfText(editor, 'Beta')
    pressKey(editor, 'Tab')
    expect(nestingDepthOfText(editor, 'Beta')).toBeGreaterThan(depthAfterIndent)

    const handled = pressKey(editor, 'Shift-Tab')

    expect(handled).toBe(true)
    expect(nestingDepthOfText(editor, 'Beta')).toBe(depthAfterIndent)
  })

  it('does not change the document when Tab is pressed outside a list', () => {
    const editor = mountEditor(LIST_MARKDOWN)
    setCaret(editor, caretBeforeText(editor, 'After text.'))
    const docBefore = editor.view.state.doc

    pressKey(editor, 'Tab')

    expect(editor.view.state.doc.eq(docBefore)).toBe(true)
  })

  it('does not wrap the block after a list when Tab is pressed right below it', () => {
    // Regression: with the caret at the end of a list item or in the block
    // right after a list, the list keymap's Tab binding used to wrap the
    // following block into the list ("Tab distorts the whole document").
    const editor = mountEditor(LIST_MARKDOWN)
    setCaret(editor, caretBeforeText(editor, 'After text.'))
    const docBefore = editor.view.state.doc
    const listCountBefore = countListNodes(editor)

    pressKey(editor, 'Tab')

    expect(editor.view.state.doc.eq(docBefore)).toBe(true)
    expect(countListNodes(editor)).toBe(listCountBefore)
  })
})

function countListNodes(editor: ReturnType<typeof createEditor>): number {
  let count = 0
  editor.view.state.doc.descendants((node) => {
    if (node.type.name === 'list') {
      count++
    }
  })
  return count
}
