import { describe, expect, it, vi } from 'vitest'

import { markdownToBlocks } from '../../blockEditor/markdownCodec'
import { createFlowEditorTools, FLOW_BLOCK_TOOL_KEYS, FLOW_INLINE_TOOL_KEYS } from './editorTools'

// The tool classes pull in Editor.js internals that cannot run in jsdom; only
// the registered keys matter here, so stub the modules.
vi.mock('@editorjs/header', () => ({ default: class {} }))
vi.mock('@editorjs/nested-list', () => ({ default: class {} }))
vi.mock('@editorjs/quote', () => ({ default: class {} }))
vi.mock('@editorjs/table', () => ({ default: class {} }))
vi.mock('@editorjs/image', () => ({ default: class {} }))
vi.mock('@editorjs/delimiter', () => ({ default: class {} }))
vi.mock('@editorjs/inline-code', () => ({ default: class {} }))
vi.mock('./blocktools/CodeWithLang', () => ({ CodeWithLang: class {} }))
vi.mock('./blocktools/RawMarkdown', () => ({ RawMarkdown: class {} }))
vi.mock('./blocktools/NestedChecklist', () => ({ NestedChecklist: class {} }))
vi.mock('./blocktools/MermaidBlock', () => ({ MermaidBlock: class {} }))
vi.mock('./blocktools/ExcalidrawBlock', () => ({ ExcalidrawBlock: class {} }))
vi.mock('./blocktools/MathBlock', () => ({ MathBlock: class {} }))
vi.mock('./blocktools/StrikeInline', () => ({ StrikeInline: class {} }))
vi.mock('./blocktools/ReferenceInline', () => ({ ReferenceInline: class {} }))
vi.mock('./blocktools/FlowAttachment', () => ({ FlowAttachment: class {} }))
vi.mock('./blocktools/FlowPDF', () => ({ FlowPDF: class {} }))
vi.mock('./blocktools/FlowCommand', () => ({ FlowCommand: class {} }))

/** Markdown exercising every construct the codec turns into a bespoke block. */
const EVERY_CONSTRUCT = [
  '# Heading',
  '',
  'Paragraph text.',
  '',
  '- bullet one',
  '  - nested bullet',
  '',
  '1. ordered one',
  '',
  '- [ ] unchecked task',
  '- [x] checked task',
  '',
  '> quoted text',
  '',
  '```go',
  'fmt.Println(1)',
  '```',
  '',
  '```mermaid',
  'graph TD;',
  '```',
  '',
  '```excalidraw',
  '{"type":"excalidraw"}',
  '```',
  '',
  '```math',
  'x^2',
  '```',
  '',
  '- Project',
  '  - child',
  '',
  '- ▾ Toggle item',
  '  - folded child',
  '',
  '| a | b |',
  '| - | - |',
  '| 1 | 2 |',
  '',
  '![alt](https://example.com/x.png)',
  '',
  '[Report](/api/files?path=data%2Fcontent%2Fgraph%2Freport.pdf)',
  '',
  '[Data sheet](/api/files?path=data%2Fcontent%2Fgraph%2Fsheet.csv)',
  '',
  '```flow-command',
  'development/20260920-002-FEAT-embed-blocks',
  'test',
  '```',
  '',
  '---',
  '',
].join('\n')

/** A raw block: constructs the codec preserves verbatim instead of modelling. */
const RAW_BLOCK_MARKDOWN = '<p><br></p>\n'

describe('createFlowEditorTools', () => {
  it('registers a tool for every block type the markdown codec emits', () => {
    const tools = createFlowEditorTools({ getDocumentPath: () => 'data/home.md', referenceDocuments: [] })

    const emitted = new Set([
      ...markdownToBlocks(EVERY_CONSTRUCT).map((block) => block.type),
      ...markdownToBlocks(RAW_BLOCK_MARKDOWN).map((block) => block.type),
    ])

    // Editor.js resolves a block through its `type`, so a missing key renders
    // an unknown block. `nestedList` vs `nested-list` was exactly that bug.
    const unregistered = [...emitted].filter((type) => type !== 'paragraph' && !(type in tools))
    expect(unregistered).toEqual([])

    // Guard the other direction too: a renamed block type must move with its tool.
    for (const key of FLOW_BLOCK_TOOL_KEYS) {
      expect(Object.keys(tools)).toContain(key)
    }
    expect(emitted).toEqual(new Set([...FLOW_BLOCK_TOOL_KEYS, 'paragraph']))
  })

  it('registers every inline mark the codec writes and the editor advertises', () => {
    const tools = createFlowEditorTools({ getDocumentPath: () => 'data/home.md', referenceDocuments: [] })
    for (const key of FLOW_INLINE_TOOL_KEYS) {
      expect(Object.keys(tools)).toContain(key)
    }
  })

  it('gives every block the global inline toolbar instead of a list of its own', () => {
    // An explicit `inlineToolbar` array does two things, both unwanted: it
    // *replaces* the global list for that block (which is how `[[doc]]`
    // references once went missing in headings only), and Editor.js prepends
    // its internal `convertTo` item to any per-block array — the second
    // block-style control the selection toolbar used to show next to
    // `textStyle` (see `assignInlineToolsToBlockTool`). Blocks either take the
    // global list (`true`) or have no inline toolbar at all (`false`).
    const tools = createFlowEditorTools({ getDocumentPath: () => 'data/home.md', referenceDocuments: [] })
    const withOwnList = Object.entries(tools).filter(([, config]) =>
      Array.isArray((config as { inlineToolbar?: unknown }).inlineToolbar),
    )
    expect(withOwnList).toEqual([])

    const header = tools['header'] as { inlineToolbar?: unknown }
    expect(header.inlineToolbar).toBe(true)
  })

  it('uses the exact stored block type for list blocks', () => {
    const tools = createFlowEditorTools({ getDocumentPath: () => 'data/home.md', referenceDocuments: [] })
    expect(Object.keys(tools)).toContain('nested-list')
    expect(Object.keys(tools)).not.toContain('nestedList')
  })
})
