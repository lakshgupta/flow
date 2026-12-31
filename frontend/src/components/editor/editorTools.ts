/**
 * Editor.js tool registry for the Flow block editor.
 *
 * This lives in its own module (rather than inline in `RichTextEditor`) so the
 * mapping from stored block `type` to tool class can be unit-tested. Editor.js
 * resolves each block through its `type` string, so a tool registered under a
 * different key silently renders as an unknown block, so an old tool name
 * must never remain registered against current block data.
 */
import Header from '@editorjs/header'
import Quote from '@editorjs/quote'
import ImageTool from '@editorjs/image'
import Delimiter from '@editorjs/delimiter'
import InlineCode from '@editorjs/inline-code'

import { createFlowImageUploader } from '../../lib/imageUploader'
import { CodeWithLang } from './blocktools/CodeWithLang'
import { RawMarkdown } from './blocktools/RawMarkdown'
import { MermaidBlock } from './blocktools/MermaidBlock'
import { ExcalidrawBlock } from './blocktools/ExcalidrawBlock'
import { MathBlock } from './blocktools/MathBlock'
import { StrikeInline } from './blocktools/StrikeInline'
import { HighlightInline } from './blocktools/HighlightInline'
import { UnderlineInline } from './blocktools/UnderlineInline'
import { FlowTable } from './blocktools/FlowTable'
import { TextColorInline } from './blocktools/TextColorInline'
import { TextStyleInline } from './blocktools/TextStyleInline'
import { ReferenceInline, type ReferenceDocumentCandidate } from './blocktools/ReferenceInline'
import { FlowAttachment } from './blocktools/FlowAttachment'
import { FlowPDF } from './blocktools/FlowPDF'
import { FlowCommand, type FlowCommandCandidate } from './blocktools/FlowCommand'
import { BlockPinTune, type BlockPinController } from './blocktools/BlockPinTune'
import { BlockIndentTune } from './blocktools/BlockIndentTune'
import { ImageResizeTune } from './blocktools/ImageResizeTune'
import { ListItem } from './blocktools/ListItem'

/**
 * Block types the markdown codec can emit (see `blockEditor/markdownCodec.ts`
 * and the Go codec in `internal/blockjson`), excluding `paragraph`, which
 * Editor.js provides itself. Every one of these needs a tool keyed with the
 * exact same name.
 */
export const FLOW_BLOCK_TOOL_KEYS = [
  'header',
  'list-item',
  'quote',
  'code',
  'table',
  'image',
  'delimiter',
  'mermaid',
  'excalidraw',
  'math',
  'attachment',
  'pdf',
  'command',
  'rawMarkdown',
] as const

/** Inline tools registered globally (built-ins are added by Editor.js). */
export const FLOW_INLINE_TOOL_KEYS = [
  'inlineCode',
  'strike',
  'reference',
  'textStyle',
  'highlight',
  'underline',
  'textColor',
] as const

export interface FlowEditorToolOptions {
  /** Returns the document path used to place uploaded images. */
  getDocumentPath: () => string | undefined
  /** Documents offered by the `[[` reference picker. */
  referenceDocuments: ReferenceDocumentCandidate[]
  /** Graph used to rank nodes in the reference picker's search. */
  referenceGraph?: string | (() => string | undefined)
  /** Command nodes offered by the command block's target picker. */
  commandDocuments?: FlowCommandCandidate[]
  /** Opens a PDF in the right-rail thread panel (the existing viewer). */
  openPDFInPanel?: (url: string, name: string) => void
  /** Pin state and pin/unpin actions for the global block tune. */
  pinController?: BlockPinController
}

/** Build the Editor.js `tools` config for the Flow block editor. */
export function createFlowEditorTools(options: FlowEditorToolOptions): Record<string, unknown> {
  // One uploader for every block that stores a file: images, attachments, and
  // PDFs all land beside the document they belong to.
  const uploadFile = async (file: File): Promise<string> => {
    const upload = createFlowImageUploader(options.getDocumentPath)
    return upload({ file, onProgress: () => {} })
  }

  return {
    header: {
      class: Header,
      // `true` (the same as the list and quote tools below) hands the block the
      // *global* inline toolbar list from the editor config. An explicit array
      // here does two things, both unwanted: it replaces the global list
      // (which is how `[[doc]]` references once went missing in headings only),
      // and Editor.js prepends its internal `convertTo` item to any *per-block*
      // array — see `assignInlineToolsToBlockTool`, which prepends `convertTo`
      // in the array branch and not in the `true` branch. That dropdown was the
      // second block-style control in the selection toolbar; `textStyle`
      // covers what it offered, so headings no longer get it.
      inlineToolbar: true,
      shortcut: 'CMD+SHIFT+H',
    },
    // The key must equal the stored block type (see FLOW_BLOCK_TOOL_KEYS).
    // One block per list item; the marker (bullet/ordered/check/toggle) lives
    // in the block data.
    'list-item': { class: ListItem, inlineToolbar: true, shortcut: 'CMD+SHIFT+L' },
    quote: { class: Quote, inlineToolbar: true, shortcut: 'CMD+SHIFT+Q' },
    code: { class: CodeWithLang, shortcut: 'CMD+SHIFT+K' },
    table: {
      class: FlowTable,
      inlineToolbar: true,
      shortcut: 'CMD+SHIFT+T',
      config: { rows: 2, cols: 2, upload: uploadFile },
    },
    image: {
      class: ImageTool,
      // Only the image tool carries a width, so the resize tune is attached
      // per tool instead of globally. An explicit list replaces the global
      // tune set for this tool, so the globals it needs are named again:
      // without `flowIndent` a nested image drew its level but never saved it.
      tunes: ['flowImageSize', 'flowIndent', 'flowBlock'],
      config: {
        // A caption is optional, not a required field: a new image (and an
        // image inside a list) shows no caption row at all, while an image that
        // already carries one keeps it and can hide it from the settings menu.
        features: { caption: 'optional' as const },
        uploader: {
          async uploadByFile(file: File) {
            return { success: 1, file: { url: await uploadFile(file) } }
          },
        },
      },
    },
    attachment: {
      class: FlowAttachment,
      config: { upload: uploadFile },
    },
    pdf: {
      class: FlowPDF,
      config: {
        upload: uploadFile,
        ...(options.openPDFInPanel === undefined ? {} : { openInPanel: options.openPDFInPanel }),
      },
    },
    command: {
      class: FlowCommand,
      config: { commands: options.commandDocuments ?? [] },
    },
    delimiter: { class: Delimiter, shortcut: 'CMD+SHIFT+D' },
    inlineCode: { class: InlineCode, shortcut: 'CMD+E' },
    // Ctrl/Cmd+Shift+S is handled by the editor shell, not here: Editor.js
    // registers an inline tool shortcut only after its toolbar opens once.
    strike: { class: StrikeInline },
    highlight: { class: HighlightInline },
    underline: { class: UnderlineInline },
    textColor: { class: TextColorInline },
    textStyle: { class: TextStyleInline },
    mermaid: { class: MermaidBlock, shortcut: 'CMD+SHIFT+M' },
    excalidraw: { class: ExcalidrawBlock },
    math: { class: MathBlock, shortcut: 'CMD+SHIFT+I' },
    reference: {
      class: ReferenceInline,
      config: { documents: options.referenceDocuments, graph: options.referenceGraph },
    },
    // Global tune (enabled for every block through the editor's `tunes` list):
    // durable block identity/creation time plus the Pin/Unpin menu entry.
    flowBlock: { class: BlockPinTune, config: { controller: options.pinController } },
    // Second global tune: per-block indentation for the tools that have no
    // nesting model of their own (tables, images, diagrams, code, quotes).
    flowIndent: { class: BlockIndentTune },
    // Image-only tune (`image.tunes`): stores the resized width percentage.
    flowImageSize: { class: ImageResizeTune },
    rawMarkdown: RawMarkdown,
  }
}
