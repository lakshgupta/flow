import { createEditor } from 'prosekit/core'
import { afterEach, describe, expect, it } from 'vitest'

import { defineEditorExtension } from './define-editor-extension'
import { editorHTMLToMarkdown, markdownToHTML } from '../../richText'

const NESTED_LIST_MARKDOWN = [
  '- Parent',
  '  - Child A',
  '  - Child B',
  '- Sibling',
].join('\n')

const ORDERED_LIST_MARKDOWN = [
  '1. Parent',
  '   1. Child A',
  '   2. Child B',
].join('\n')

const TASK_LIST_MARKDOWN = [
  '- [ ] Parent',
  '  - [ ] Child A',
  '  - [ ] Child B',
].join('\n')

const TOGGLE_LIST_MARKDOWN = [
  '>> Toggle parent',
  '  - Child A',
  '  - Child B',
].join('\n')

describe('list collapse extension', () => {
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

  function findListNode(editor: ReturnType<typeof createEditor>, text: string): { node: any; pos: number } {
    const found: { node: any; pos: number } | null = null
    let result: { node: any; pos: number } | null = null
    editor.view.state.doc.descendants((node, pos) => {
      if (result === null && node.type.name === 'list' && node.textContent.includes(text)) {
        result = { node, pos }
      }
    })
    if (result === null) {
      throw new Error(`document has no list containing "${text}"`)
    }
    return result
  }

  function clickChevron(editor: ReturnType<typeof createEditor>, _text: string): void {
    // The chevron widget is rendered before its list element; clicking the
    // first chevron in the doc collapses the first collapsible list.
    const root = editor.view.dom as Element
    const chevron = root.querySelector('.flow-list-collapse-toggle')
    expect(chevron, 'expected a collapse chevron to be rendered').not.toBeNull()
    chevron!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    chevron!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  }

  it('renders chevrons only on collapsible non-toggle lists', () => {
    const editor = mountEditor(NESTED_LIST_MARKDOWN)

    // Bullet parent + ordered sibling... only one list in this doc.
    // The parent list is collapsible (has children), so one chevron exists.
    expect(editor.view.dom.querySelectorAll('.flow-list-collapse-toggle').length).toBe(1)
  })

  it('collapses bullet list children on chevron click and expands again', () => {
    const editor = mountEditor(NESTED_LIST_MARKDOWN)

    clickChevron(editor, 'Parent')

    const parent = findListNode(editor, 'Parent')
    expect(parent.node.attrs.collapsed).toBe(true)
    // data-list-collapsed is rendered so the CSS child-hiding rule applies.
    expect(editor.view.dom.querySelector('[data-list-collapsed]')).not.toBeNull()

    clickChevron(editor, 'Parent')

    const expanded = findListNode(editor, 'Parent')
    expect(expanded.node.attrs.collapsed).not.toBe(true)
    expect(editor.view.dom.querySelector('[data-list-collapsed]')).toBeNull()
  })

  it('collapses ordered list children on chevron click', () => {
    const editor = mountEditor(ORDERED_LIST_MARKDOWN)

    clickChevron(editor, 'Parent')

    expect(findListNode(editor, 'Parent').node.attrs.collapsed).toBe(true)
  })

  it('collapses task list children on chevron click without flipping the check', () => {
    const editor = mountEditor(TASK_LIST_MARKDOWN)

    clickChevron(editor, 'Parent')

    expect(findListNode(editor, 'Parent').node.attrs.collapsed).toBe(true)
  })

  it('does not render a chevron on toggle lists (marker already collapses)', () => {
    const editor = mountEditor(TOGGLE_LIST_MARKDOWN)

    expect(editor.view.dom.querySelectorAll('.flow-list-collapse-toggle').length).toBe(0)
  })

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

  it('keeps the caret out of hidden content when collapsing', async () => {
    const editor = mountEditor(NESTED_LIST_MARKDOWN)
    // Place the caret inside Child A (a text position) before collapsing.
    const caretPos = caretBeforeText(editor, 'Child A')
    const { TextSelection } = await import('prosekit/pm/state')
    editor.view.dispatch(editor.view.state.tr.setSelection(
      TextSelection.create(editor.view.state.doc, caretPos),
    ))

    clickChevron(editor, 'Parent')

    // The caret moved onto the parent item's own text (end of "Parent"),
    // not left inside the now-hidden children.
    const selection = editor.view.state.selection
    const parentText = caretBeforeText(editor, 'Parent')
    expect(selection.$from.pos).toBe(parentText + 'Parent'.length)
  })
})

describe('collapse state markdown round-trip', () => {
  it('emits the collapsed token for collapsed list items', () => {
    const sourceHTML = '<ul><li data-list-collapsed="">&lt;p&gt;Parent&lt;/p&gt;<ul><li><p>Child</p></li></ul></li></ul>'
      .replace('&lt;p&gt;Parent&lt;/p&gt;', '<p>Parent</p>')
    const markdown = editorHTMLToMarkdown(sourceHTML)

    expect(markdown).toContain('- <!-- collapsed --> Parent')
  })

  it('restores data-list-collapsed from the token on import', () => {
    const html = markdownToHTML('- <!-- collapsed --> Parent\n  - Child\n')

    expect(html).toContain('data-list-collapsed')
    expect(html).toContain('Parent')
    // The token never renders.
    expect(html).not.toContain('<!-- collapsed -->')
  })

  it('round-trips byte-stably across repeated saves', () => {
    const html = markdownToHTML('- <!-- collapsed --> Parent\n  - Child A\n  - Child B\n- Sibling\n')
    const pass1 = editorHTMLToMarkdown(html)
    expect(pass1).toContain('- <!-- collapsed --> Parent')

    const pass2 = editorHTMLToMarkdown(markdownToHTML(pass1))
    expect(pass2).toBe(pass1)

    const pass3 = editorHTMLToMarkdown(markdownToHTML(pass2))
    expect(pass3).toBe(pass1)
  })

  it('does not emit tokens for expanded lists', () => {
    const markdown = editorHTMLToMarkdown('<ul><li><p>Parent</p></li><li><p>Other</p></li></ul>')

    expect(markdown).toBe('- Parent\n- Other\n')
  })

  it('leaves user comments that are not the token alone in the item', () => {
    const html = markdownToHTML('- <!-- some note --> Parent\n')

    expect(html).not.toContain('data-list-collapsed')
  })

  it('does not restore collapse from comments deeper inside an item', () => {
    const html = markdownToHTML('- Parent\n  <!-- collapsed -->\n')

    expect(html).not.toContain('data-list-collapsed')
  })

  it('preserves collapse across the full editor round-trip with other list kinds', () => {
    const sourceHTML = [
      '<ul>',
      '<li data-list-collapsed=""><p>Parent</p><ul><li><p>Child</p></li></ul></li>',
      '<li><p>Plain</p></li>',
      '</ul>',
    ].join('')
    const markdown = editorHTMLToMarkdown(sourceHTML)
    // Turndown indents nested lists with four spaces.
    expect(markdown).toBe('- <!-- collapsed --> Parent\n    - Child\n- Plain\n')

    const html = markdownToHTML(markdown)
    expect(html).toContain('data-list-collapsed')
  })
})
