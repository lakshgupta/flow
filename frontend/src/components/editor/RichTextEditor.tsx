import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import EditorJS from '@editorjs/editorjs'
import Undo from 'editorjs-undo'

import { Calendar } from '@/components/ui/calendar'
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog'
import type { InlineReference } from '../../types'
import { createFlowImageUploader, getWailsUpload, getWailsUploadFromPath } from '../../lib/imageUploader'
import { hasImageExtension } from './image-utils'
import { embedBlockForFile, imageBlockData } from './blocktools/embedBlock'
import { DropDiagBanner } from './ui/drop-diag-banner'
import type { DropDiagEntry } from './ui/drop-diag-banner'
import { markdownToBlocks, blocksToMarkdown, type FlowBlock } from '../../blockEditor/markdownCodec'
import { resolveReferenceBlocks, unresolveReferenceBlocks } from '../../blockEditor/referenceLinks'
import { applySearchHighlight, clearSearchHighlight } from './searchHighlightDom'
import { createFlowEditorTools } from './editorTools'
import { ReferenceAutocomplete } from './blocktools/ReferenceAutocomplete'
import { ListRunSelector, installExecCommandFanOut } from '../../lib/listSelection'
import type { ReferenceDocumentCandidate } from './blocktools/ReferenceInline'

/**
 * RichTextEditor — Editor.js-backed block editor behind the same component
 * contract the ProseKit implementation used (identical props and imperative
 * handle), so every mount point (HomeSurface, DocumentEditorPane ×2,
 * ThreadPanels ×3, RightSidebarPanel) works unchanged.
 *
 * Data flow (see design/20260919-001-FEAT-editorjs-migration):
 *   typing → Editor.js onChange → blocksToMarkdown (debounced) → onChange(md)
 *   external push → markdownToBlocks → editor.render (only when md differs)
 *
 * Durability contract (unchanged from ProseKit era):
 *   - Saves never depend on the debounced onChange: flush paths read
 *     getMarkdown(), which returns last-good markdown immediately and kicks
 *     a fresh serialization in the background for the next save.
 *   - Autosave echoes are skipped (lastEmittedRef) so external pushes never
 *     clobber live typing.
 */

/** Open an external URL in the system browser.
 *  In Wails desktop mode, `window.runtime.BrowserOpenURL` opens the URL in the
 *  user's default browser. In browser mode, a temporary <a> click is used. */
function openExternalLink(href: string) {
  const runtime = typeof window !== 'undefined'
    ? (window as unknown as Record<string, unknown>).runtime as Record<string, ((url: string) => void) | undefined> | undefined
    : undefined
  if (typeof runtime?.BrowserOpenURL === 'function') {
    runtime.BrowserOpenURL(href)
    return
  }
  const a = document.createElement('a')
  a.href = href
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

/** Extract file paths/URIs from a text/html string. Some Linux file
 *  managers (e.g. Nautilus) provide the drop data as HTML. */
function extractPathsFromHTML(html: string): string[] {
  const paths: string[] = []
  // file:// URIs embedded in href attributes or plain text
  const uriMatches = html.matchAll(/file:\/\/[^\s"'<>]+/g)
  for (const m of uriMatches) {
    paths.push(m[0])
  }
  // Absolute paths that look like images (no scheme prefix)
  if (paths.length === 0) {
    const pathMatches = html.matchAll(/(?:href|src)=["']?(\/[^\s"'>]+)["']?/g)
    for (const m of pathMatches) {
      const p = m[1]
      if (hasImageExtension(p)) {
        paths.push('file://' + p)
      }
    }
  }
  // Bare absolute paths on separate lines
  if (paths.length === 0) {
    const lines = html.split('\n').map((l) => l.trim()).filter((l) => l.length > 0)
    for (const line of lines) {
      if (line.startsWith('/') && hasImageExtension(line)) {
        paths.push('file://' + line)
      }
    }
  }
  return paths
}

/**
 * Trailing window for coalescing the blocks→markdown→onChange emission while
 * typing. Saving never depends on this callback: every change also refreshes
 * the last-good refs that flush paths read immediately, so a short delay is
 * safe.
 */
export const DOC_CHANGE_EMIT_DELAY_MS = 100

/**
 * Editor.js output in *stored* form: a flow-reference anchor goes back to the
 * canonical wiki token before any caller sees it. That keeps the emitted
 * blocks — and the markdown derived from them — in the one form the backend's
 * reference parser reads, and it is what makes a load followed by a no-op edit
 * emit blocks deep-equal to the stored ones (the save gate stays quiet).
 */
function canonicalizeSavedBlocks(saved: { blocks?: unknown } | undefined): FlowBlock[] {
  return unresolveReferenceBlocks((saved?.blocks ?? []) as FlowBlock[])
}

export interface RichTextEditorProps {
  value: string
  /**
   * Canonical Editor.js block JSON for the document. When present the editor
   * mounts (and re-renders on external pushes) straight from these blocks,
   * without parsing `value` as markdown. `value` remains the derived markdown
   * for consumers that need it (TOC, search, PDF) and as the fallback for
   * documents that have no stored blocks (for example command bodies).
   */
  blocks?: FlowBlock[]
  /** Receives the derived markdown and the canonical block JSON for every
   *  edit, so callers can persist block JSON without a markdown round-trip. */
  onChange: (markdown: string, blocks: FlowBlock[]) => void
  placeholder?: string
  ariaLabel?: string
  className?: string
  inlineReferences?: InlineReference[]
  referenceLookupGraph?: string
  onReferenceOpen?: (documentId: string, graphPath: string) => void
  onDateOpen?: (date: string) => void
  onAssetOpenInThread?: (assetHref: string, assetName: string, kind: "pdf" | "text") => void
  scrollToHeadingSlug?: string | null
  onScrollCompleted?: () => void
  /** The canonical relative path of the document being edited (e.g. data/content/design/note.md).
   *  When set, uploaded images are saved alongside the document. */
  documentPath?: string
  searchQuery?: string
  searchIndex?: number
}

export interface RichTextEditorHandle {
  /** Awaits a live serialization and returns the newest content.
   *
   * Flush paths (navigation, teardown, autosave) must use this instead of the
   * synchronous getters: Editor.js refreshes its own change observer on a
   * trailing timer, so a click can arrive while the sync getters still hold the
   * previous snapshot. */
  flush?: () => Promise<{ markdown: string; blocks: FlowBlock[] }>
  getMarkdown: () => string
  /** Canonical block JSON of the last committed content. */
  getBlocks: () => FlowBlock[]
  getDocText?: () => string
  getSearchCount?: () => number
}

/** Stable key for comparing block content without re-serializing every render. */
function serializeBlocks(blocks: FlowBlock[]): string {
  return JSON.stringify(blocks ?? [])
}

function createInlineReferenceRenderKey(inlineReferences?: InlineReference[]): string {
  if (!inlineReferences || inlineReferences.length === 0) {
    return ''
  }

  return inlineReferences
    .map((reference) => [
      reference.token,
      reference.targetId,
      reference.targetGraph,
      reference.targetTitle,
      reference.targetPath,
      reference.targetBreadcrumb,
    ].join('\u0001'))
    .join('\u0002')
}

/** True when a block list represents an empty document (no visible content). */
function isDocumentEmpty(blocks: FlowBlock[]): boolean {
  if (blocks.length === 0) return true
  if (blocks.length === 1) {
    const data = blocks[0].data
    const text = typeof data.text === 'string' ? data.text : undefined
    if (text !== undefined) return text.replace(/<[^>]*>/g, '').trim() === ''
    const source = typeof data.source === 'string' ? data.source : undefined
    if (source !== undefined) return source.trim() === ''
  }
  return false
}

export const RichTextEditor = forwardRef<RichTextEditorHandle, RichTextEditorProps>(function RichTextEditor(
  { value, blocks, onChange, placeholder, ariaLabel, className, inlineReferences, referenceLookupGraph, onReferenceOpen, onDateOpen, onAssetOpenInThread, scrollToHeadingSlug, onScrollCompleted, documentPath, searchQuery = "", searchIndex = 0 }: RichTextEditorProps,
  ref,
) {
  const [datePickerOpen, setDatePickerOpen] = useState(false)
  const [dropDiags, setDropDiags] = useState<DropDiagEntry[]>([])
  const dropDiagIdRef = useRef(0)
  const editorContainerRef = useRef<HTMLDivElement | null>(null)
  const editorHolderRef = useRef<HTMLDivElement | null>(null)
  const selectedAssetAnchorRef = useRef<HTMLAnchorElement | null>(null)
  const [selectedAssetForToolbar, setSelectedAssetForToolbar] = useState<{ href: string; name: string; left: number; top: number } | null>(null)
  const [editorReady, setEditorReady] = useState(false)
  const initialBlocksRef = useRef<FlowBlock[]>(blocks ?? markdownToBlocks(value))
  const [isEmpty, setIsEmpty] = useState(() => isDocumentEmpty(initialBlocksRef.current))

  // Stable refs for the latest props so the one-time editor creation and the
  // emit path never read stale values.
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const searchStateRef = useRef({ searchQuery, searchIndex })
  searchStateRef.current = { searchQuery, searchIndex }
  const scrollToStateRef = useRef({ scrollToHeadingSlug, onScrollCompleted })
  scrollToStateRef.current = { scrollToHeadingSlug, onScrollCompleted }

  // Keep a stable uploader so the Image tool always has the latest documentPath.
  const documentPathRef = useRef(documentPath)
  documentPathRef.current = documentPath
  const getDocumentPath = useCallback(() => documentPathRef.current, [])

  // The editor tools are constructed once, so the PDF reader's "open in panel"
  // action reaches the host through a ref rather than a captured prop.
  const onAssetOpenInThreadRef = useRef(onAssetOpenInThread)
  onAssetOpenInThreadRef.current = onAssetOpenInThread

  // The markdown this editor most recently emitted (echo-skip marker) and the
  // last markdown known to be good for durability (returned by getMarkdown()
  // even while a serialization is in flight).
  const lastEmittedRef = useRef(value)
  const lastGoodMarkdownRef = useRef(value)
  // Block-JSON echo-skip markers (the canonical content channel).
  const lastEmittedBlocksRef = useRef<string>(serializeBlocks(blocks ?? markdownToBlocks(value)))
  const lastRenderedBlocksRef = useRef<string | null>(null)
  const lastGoodBlocksRef = useRef<FlowBlock[]>(blocks ?? markdownToBlocks(value))
  // Last external value actually rendered into the editor (push-skip marker).
  const lastRenderedValueRef = useRef<string | null>(null)
  // Set while a programmatic render/insert is in flight so the resulting
  // onChange burst is suppressed.
  const suppressEmitRef = useRef(false)
  // Insertions (and the emit that follows them) that arrived before the live
  // Editor.js instance finished initializing. Editor.js has no block API until
  // then, so dropping them lost the file the user had just dropped mid-remount.
  const pendingBlockInsertsRef = useRef<Array<{ type: string; data: unknown }>>([])
  const pendingEmitRef = useRef(false)

  const inlineReferenceRenderKey = createInlineReferenceRenderKey(inlineReferences)
  const inlineReferenceRenderKeyRef = useRef(inlineReferenceRenderKey)
  inlineReferenceRenderKeyRef.current = inlineReferenceRenderKey

  // The one-time editor creation and the render effects below read the latest
  // props through refs: the reference resolve pass needs `inlineReferences` at
  // render time, when only refs are in scope (see the mount effect's deps).
  const inlineReferencesRef = useRef(inlineReferences)
  inlineReferencesRef.current = inlineReferences
  const referenceLookupGraphRef = useRef(referenceLookupGraph)
  referenceLookupGraphRef.current = referenceLookupGraph
  const blocksRef = useRef(blocks)
  blocksRef.current = blocks

  // Document candidates for the reference inline tool. The tool receives the
  // array once at construction (Editor.js tool config is fixed), so the shell
  // mutates this array in place on each render — the picker always reads the
  // current workspace documents at click time.
  const referenceCandidatesRef = useRef<ReferenceDocumentCandidate[]>([])
  const nextReferenceCandidates = (inlineReferences ?? []).map((reference) => ({
    id: reference.targetId,
    title: reference.targetTitle,
    graph: reference.targetGraph,
  }))
  if (
    nextReferenceCandidates.length !== referenceCandidatesRef.current.length ||
    nextReferenceCandidates.some((candidate, index) => {
      const existing = referenceCandidatesRef.current[index]
      return existing.id !== candidate.id || existing.title !== candidate.title || existing.graph !== candidate.graph
    })
  ) {
    referenceCandidatesRef.current.splice(0, referenceCandidatesRef.current.length, ...nextReferenceCandidates)
  }

  const emitTimerRef = useRef<number | null>(null)

  const cancelPendingEmit = useCallback(() => {
    if (emitTimerRef.current !== null) {
      window.clearTimeout(emitTimerRef.current)
      emitTimerRef.current = null
    }
  }, [])

/**
 * Markdown files in this workspace conventionally end with a newline; the
 * ProseKit-era serializer appended one and consumers (diffs, CLI) rely on it.
 */
function withTrailingNewline(markdown: string): string {
  if (markdown === '' || markdown.endsWith('\n')) return markdown
  return `${markdown}\n`
}

  /** Serialize the editor's current blocks and emit them (plus derived
   *  markdown) to the parent. Block JSON is the canonical channel; markdown is
   *  derived once for display consumers and the save payload no longer
   *  round-trips through it. */
  const emitNow = useCallback((editorInstance: EditorJS) => {
    void editorInstance.save().then((saved) => {
      const savedBlocks = canonicalizeSavedBlocks(saved)
      const markdown = withTrailingNewline(blocksToMarkdown(savedBlocks))
      lastEmittedRef.current = markdown
      lastGoodMarkdownRef.current = markdown
      lastEmittedBlocksRef.current = serializeBlocks(savedBlocks)
      lastGoodBlocksRef.current = savedBlocks
      setIsEmpty(isDocumentEmpty(savedBlocks))
      onChangeRef.current(markdown, savedBlocks)
    }).catch(() => {
      // Serialization failure: keep the parent at last-good markdown and
      // surface via console for diagnosis; nothing is silently lost because
      // getMarkdown() returns lastGoodMarkdownRef in the meantime.
      // eslint-disable-next-line no-console
      console.error('[flow] editor save() failed; keeping last-good markdown')
    })
  }, [])

  /**
   * Insert a block into the editor that is live *now*.
   *
   * An upload resolves asynchronously, and the editor instance is destroyed
   * and recreated whenever its host remounts — for example while a document
   * pane re-renders. The instance captured when the drop arrived is then dead
   * (`blocks` is gone, and inserting through it throws), which silently lost
   * the file the user dropped. Re-reading the ref at insert time keeps the
   * block in the current editor and drops it cleanly if there is none.
   *
   * A *newly* created instance is a second, larger window: Editor.js attaches
   * its `blocks` API only once initialization finishes, so a drop that lands
   * between the mount effect and `isReady` used to find no BlockManager and
   * vanish. Those insertions are queued and applied by
   * {@link flushPendingBlockInserts} the moment the instance becomes usable.
   */
  const insertBlock = useCallback((type: string, data: unknown): void => {
    const editorInstance = editorRef.current
    if (editorInstance === null) return
    const blocks = (editorInstance as { blocks?: EditorJS['blocks'] }).blocks
    if (blocks === undefined) {
      pendingBlockInsertsRef.current.push({ type, data })
      return
    }
    blocks.insert(type, data as never, undefined, undefined, true)
  }, [])

  /** Emit from the live editor; a torn-down instance has nothing to save.
   *
   * When the live instance is still initializing there is nothing to serialize
   * yet: remember the emit so {@link flushPendingBlockInserts} performs it once
   * the queued insertions have landed. */
  const emitLiveEditor = useCallback((): void => {
    const editorInstance = editorRef.current
    if (editorInstance === null) return
    if ((editorInstance as { blocks?: EditorJS['blocks'] }).blocks === undefined) {
      pendingEmitRef.current = true
      return
    }
    emitNow(editorInstance)
  }, [emitNow])

  /** Apply insertions queued while the live instance was still initializing
   *  (see {@link insertBlock}), then emit once so the parent — and with it the
   *  autosave — observes them. No-op when nothing was queued. */
  const flushPendingBlockInserts = useCallback((editorInstance: EditorJS): void => {
    const blocks = (editorInstance as { blocks?: EditorJS['blocks'] }).blocks
    if (blocks === undefined) return
    const pending = pendingBlockInsertsRef.current
    const shouldEmit = pendingEmitRef.current
    if (pending.length === 0 && !shouldEmit) return

    pendingBlockInsertsRef.current = []
    pendingEmitRef.current = false
    suppressEmitRef.current = true
    try {
      for (const entry of pending) {
        blocks.insert(entry.type, entry.data as never, undefined, undefined, true)
      }
    } finally {
      suppressEmitRef.current = false
    }
    if (shouldEmit) emitNow(editorInstance)
  }, [emitNow])

  /**
   * Upload dropped or pasted files and insert the matching embed block.
   *
   *  Only reached for files no registered tool claims — images keep flowing
   *  through the image tool's own paste config — so a PDF becomes a reader
   *  block and anything else an attachment card.
   */
  const insertEmbedFiles = useCallback(async (files: File[]): Promise<void> => {
    if (editorRef.current === null || files.length === 0) return
    const upload = createFlowImageUploader(getDocumentPath)
    suppressEmitRef.current = true
    try {
      for (const file of files) {
        try {
          const url = await upload({ file, onProgress: () => {} })
          const block = embedBlockForFile(file, url, file.size)
          insertBlock(block.type, block.data)
        } catch (error) {
          // eslint-disable-next-line no-console
          console.error('[flow] dropped file upload failed', { name: file.name, error })
        }
      }
    } finally {
      suppressEmitRef.current = false
      // Emit once for the whole batch, as with the Linux drop path.
      emitLiveEditor()
    }
  }, [emitLiveEditor, getDocumentPath, insertBlock])

  /** Refresh the durability refs (`getMarkdown`/`getBlocks` results) from the
   *  live editor without notifying the parent.
   *
   *  Editor.js serialization is async, so a change only becomes observable to a
   *  flush path once this resolves. Refreshing on every change — rather than
   *  only when the debounced emit below runs — is what makes "type, then
   *  immediately open another document" persist the newest content instead of
   *  the previous snapshot. The parent notification stays debounced so typing
   *  does not re-render the parent on every keystroke. */
  const refreshSnapshotRefs = useCallback((editorInstance: EditorJS) => {
    void editorInstance.save().then((saved) => {
      const savedBlocks = canonicalizeSavedBlocks(saved)
      lastGoodBlocksRef.current = savedBlocks
      lastGoodMarkdownRef.current = withTrailingNewline(blocksToMarkdown(savedBlocks))
      setIsEmpty(isDocumentEmpty(savedBlocks))
    }).catch(() => {
      // Serialization failed: last-good stays authoritative; nothing is lost.
    })
  }, [])

  const flushPendingEmit = useCallback((editorInstance: EditorJS) => {
    cancelPendingEmit()
    if (suppressEmitRef.current) {
      suppressEmitRef.current = false
      return
    }
    emitNow(editorInstance)
  }, [cancelPendingEmit, emitNow])

  // ---------------------------------------------------------------------------
  // Editor lifecycle (created once; content managed via effects below)
  // ---------------------------------------------------------------------------

  const editorRef = useRef<EditorJS | null>(null)
  // One selector per editor instance; the run itself is document-global (see
  // `lib/listSelection`), which is what lets the thread panel and the main
  // editor share the same behaviour without double-handling a gesture.
  const [listRunSelector] = useState(() => new ListRunSelector())

  useEffect(() => {
    const holder = editorHolderRef.current
    if (!holder) return

    suppressEmitRef.current = true
    const referenceAutocomplete = new ReferenceAutocomplete(holder, {
      graph: () => referenceLookupGraphRef.current,
    })
    // Editor.js's own official tools and our local tools don't satisfy the
    // strict `ToolConstructable` type (e.g. render signature variance), but
    // they are the documented, working integrations — cast the config.
    const tools = createFlowEditorTools({
      getDocumentPath,
      referenceDocuments: referenceCandidatesRef.current,
      referenceGraph: () => referenceLookupGraphRef.current,
      // Reuse the asset viewer the thread panel already opens PDFs with.
      openPDFInPanel: (url, name) => onAssetOpenInThreadRef.current?.(url, name, 'pdf'),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any
    // Global inline toolbar: standard marks, the Flow reference picker, the
    // block-style control, and the palette-backed highlight / text colour tools.
    const instance = new EditorJS({
      holder,
      autofocus: false,
      inlineToolbar: [
        'bold',
        'italic',
        'strike',
        'inlineCode',
        'link',
        'reference',
        'textStyle',
        'highlight',
        'textColor',
      ],
      tools,
      onChange: () => {
        if (suppressEmitRef.current) return
        const current = editorRef.current
        if (!current) return
        // Durability refs first: a flush path that runs before the debounced
        // emit (typing then immediately switching documents) has to read the
        // newest content, not the previous snapshot.
        refreshSnapshotRefs(current)
        if (emitTimerRef.current !== null) return
        emitTimerRef.current = window.setTimeout(() => flushPendingEmit(current), DOC_CHANGE_EMIT_DELAY_MS)
      },
      placeholder: placeholder ?? '',
      minHeight: 40,
    })

    // A drag (or shift-click) inside a nested list selects the whole run of
    // items: the browser clamps a selection to one item's editing host, so the
    // shell owns the run instead (see `lib/listSelection`).
    listRunSelector.attach(holder)
    const removeExecCommandFanOut = installExecCommandFanOut()

    editorRef.current = instance

    void instance.isReady.then(() => {
      // Initial render straight from the stored blocks when available; `value`
      // (markdown) is only parsed as a fallback for documents without blocks.
      const initialBlocks = initialBlocksRef.current
      lastRenderedValueRef.current = value
      lastRenderedBlocksRef.current = serializeBlocks(initialBlocks)
      suppressEmitRef.current = true
      void instance.render({ time: Date.now(), blocks: resolveReferenceBlocks(initialBlocks, inlineReferencesRef.current) } as never).then(() => {
        // Re-arm user edits: everything until now was programmatic.
        suppressEmitRef.current = false
        setEditorReady(true)
        // Undo/redo (editorjs-undo) must attach AFTER the editor is fully
        // initialized and the initial document is rendered: the plugin reads
        // editor.configuration (absent during the constructor) and its
        // baseline stack should start from the initial content.
        new Undo({ editor: instance })
        // The `blocks` API exists from here on, so anything a drop queued while
        // this instance was initializing can finally be inserted.
        flushPendingBlockInserts(instance)
      })
    }).catch(() => {
      setEditorReady(true)
    })

    return () => {
      cancelPendingEmit()
      referenceAutocomplete.destroy()
      listRunSelector.detach(holder)
      removeExecCommandFanOut()
      editorRef.current = null
      setEditorReady(false)
      // destroy() is async-safe in Editor.js 2.31; swallow teardown errors
      // that fire when the holder is already detached.
      try {
        void instance.destroy()
      } catch {
        // holder already detached — nothing to clean up
      }
    }
    // Created once per mount; all later prop changes flow through effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ---------------------------------------------------------------------------
  // External value pushes (document switch / external edit)
  // ---------------------------------------------------------------------------

  useEffect(() => {
    const editorInstance = editorRef.current
    if (!editorInstance || !editorReady) return

    // Canonical channel: when the document carries block JSON, render from it.
    if (blocks !== undefined) {
      const blocksKey = serializeBlocks(blocks)
      // Echo of our own output, or a push already rendered: nothing to do.
      if (blocksKey === lastEmittedBlocksRef.current) return
      if (blocksKey === lastRenderedBlocksRef.current) return
      // Local edits pending — the pending emit reconciles the parent shortly.
      if (emitTimerRef.current !== null) return

      cancelPendingEmit()
      lastRenderedBlocksRef.current = blocksKey
      lastEmittedBlocksRef.current = blocksKey
      lastGoodBlocksRef.current = blocks
      lastRenderedValueRef.current = value
      lastEmittedRef.current = value
      lastGoodMarkdownRef.current = value
      suppressEmitRef.current = true
      void editorInstance.render({ time: Date.now(), blocks: resolveReferenceBlocks(blocks, inlineReferencesRef.current) } as never).then(() => {
        suppressEmitRef.current = false
        setIsEmpty(isDocumentEmpty(blocks))
      })
      return
    }

    // Fallback (no stored blocks): markdown is the only content channel.
    if (value === lastEmittedRef.current) return
    if (value === lastRenderedValueRef.current) return
    if (emitTimerRef.current !== null) return

    cancelPendingEmit()
    lastRenderedValueRef.current = value
    lastEmittedRef.current = value
    lastGoodMarkdownRef.current = value
    suppressEmitRef.current = true
    void editorInstance.render({ time: Date.now(), blocks: resolveReferenceBlocks(markdownToBlocks(value), inlineReferencesRef.current) } as never).then(() => {
      suppressEmitRef.current = false
      setIsEmpty(isDocumentEmpty(markdownToBlocks(value)))
    })
  }, [blocks, value, editorReady, cancelPendingEmit])

  // Re-resolve reference links when the resolved reference set changes while
  // the same content is on screen: Home renders its blocks before the graph
  // tree — and with it `inlineReferences` — finishes loading, so a first render
  // can see tokens it cannot resolve yet. Skipped while a local edit is in
  // flight: the push path owns the editor then, and a re-render would drop it.
  useEffect(() => {
    if (!editorReady) return
    const editorInstance = editorRef.current
    const current = blocksRef.current
    // Markdown-only editors (command bodies) have no block channel to push.
    if (editorInstance === null || current === undefined) return
    if (emitTimerRef.current !== null) return
    // Only re-render content this editor itself emitted (or loaded): anything
    // else means the parent has not caught up with local edits yet.
    if (serializeBlocks(current) !== lastEmittedBlocksRef.current) return

    suppressEmitRef.current = true
    void editorInstance.render({
      time: Date.now(),
      blocks: resolveReferenceBlocks(current, inlineReferencesRef.current),
    } as never).then(() => {
      suppressEmitRef.current = false
    }).catch(() => {
      suppressEmitRef.current = false
    })
  }, [inlineReferenceRenderKey, editorReady])

  // Cancel any pending emit on unmount. Navigation flush paths already read
  // getMarkdown() (which also cancels) before switching documents, so a
  // deferred onChange can never fire against a different document.
  useEffect(() => () => { cancelPendingEmit() }, [cancelPendingEmit])

  // ---------------------------------------------------------------------------
  // Scroll to heading by slug (TOC clicks) — DOM pass over rendered blocks
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (!editorReady) return
    const { scrollToHeadingSlug: slug, onScrollCompleted: completed } = scrollToStateRef.current
    if (!slug) return
    const dom = editorHolderRef.current
    if (!dom) return
    const headings = dom.querySelectorAll('h1, h2, h3, h4, h5, h6')
    for (const heading of headings) {
      if ((heading.textContent ?? '').trim() === slug.replace(/-/g, ' ')) {
        heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
        completed?.()
        break
      }
    }
  }, [editorReady, scrollToHeadingSlug])

  // ---------------------------------------------------------------------------
  // Search highlight: DOM pass over rendered blocks (no model mutation)
  // ---------------------------------------------------------------------------

  // Match count from the last highlight pass; surfaced via getSearchCount().
  const searchCountRef = useRef(0)
  // Bumped after each content render so highlighting re-runs over new DOM.
  const contentVersionRef = useRef(0)

  useEffect(() => {
    if (!editorReady) return
    const holder = editorHolderRef.current
    if (!holder) return

    if (searchQuery.trim() === '') {
      clearSearchHighlight(holder)
      searchCountRef.current = 0
      return
    }

    const { count } = applySearchHighlight(holder, searchQuery, searchIndex)
    searchCountRef.current = count

    // Scroll the current match into view.
    if (count > 0) {
      requestAnimationFrame(() => {
        const current = holder.querySelector('.flow-search-match-current') as HTMLElement | null
        if (current) {
          current.scrollIntoView({ block: 'center', behavior: 'smooth' })
        }
      })
    }
  }, [editorReady, searchQuery, searchIndex, value])

  // ---------------------------------------------------------------------------
  // Link click handling (external URLs, assets, dates, references)
  // ---------------------------------------------------------------------------

  const positionAssetToolbar = useCallback((anchor: HTMLAnchorElement, href: string, name: string) => {
    const container = editorContainerRef.current
    const containerBounds = container?.getBoundingClientRect()
    const anchorBounds = anchor.getBoundingClientRect()
    if (containerBounds !== undefined) {
      const containerScrollLeft = container?.scrollLeft ?? 0
      const containerScrollTop = container?.scrollTop ?? 0
      const approxToolbarWidth = 240
      const maxLeft = Math.max(8, containerBounds.width - approxToolbarWidth - 8)
      const desiredLeft = anchorBounds.right - containerBounds.left + containerScrollLeft + 8
      const desiredTop = anchorBounds.top - containerBounds.top + containerScrollTop - 2
      setSelectedAssetForToolbar({
        href,
        name,
        left: Math.max(8, Math.min(desiredLeft, maxLeft)),
        top: Math.max(8, desiredTop),
      })
      return
    }

    setSelectedAssetForToolbar({ href, name, left: 8, top: 8 })
  }, [])

  const handleEditorClickCapture = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const rawTarget = event.target
    const target = rawTarget instanceof HTMLElement
      ? rawTarget
      : rawTarget instanceof Text
        ? rawTarget.parentElement
        : null
    if (target === null) {
      setSelectedAssetForToolbar(null)
      return
    }

    const anchor = target.closest('a')
    if (!(anchor instanceof HTMLAnchorElement)) {
      return
    }

    const href = anchor.getAttribute('href') ?? anchor.href

    // Cmd/Ctrl+Click on a regular URL opens it in the browser
    if ((event.metaKey || event.ctrlKey) && href && !href.startsWith('#') && !href.startsWith('/api/files')) {
      event.preventDefault()
      event.stopPropagation()
      openExternalLink(href)
      selectedAssetAnchorRef.current = null
      setSelectedAssetForToolbar(null)
      return
    }

    // Asset links get a hover toolbar (download / open in thread).
    if (href.startsWith('/api/files')) {
      event.preventDefault()
      const name = decodeURIComponent(href.split('path=')[1]?.split('&')[0] ?? 'asset').split('/').pop() ?? 'asset'
      if ((event.metaKey || event.ctrlKey) && onAssetOpenInThread !== undefined) {
        const kind: 'pdf' | 'text' = /\.(pdf|PDF)$/.test(name) ? 'pdf' : 'text'
        onAssetOpenInThread(href, name, kind)
        setSelectedAssetForToolbar(null)
        return
      }
      selectedAssetAnchorRef.current = anchor
      positionAssetToolbar(anchor, href, name)
      return
    }

    // Date links open the entry for that date.
    const dateMatch = href.includes('#flow-date?') ? new URLSearchParams(href.split('?')[1] ?? '').get('date') : null
    if (dateMatch && /^\\d{4}-\\d{2}-\\d{2}$/.test(dateMatch)) {
      event.preventDefault()
      onDateOpen?.(dateMatch)
      setSelectedAssetForToolbar(null)
      return
    }

    // Wiki-style reference links open the target document.
    if (href.includes('#flow-reference?')) {
      const params = new URLSearchParams(href.split('?')[1] ?? '')
      const targetId = params.get('target') ?? ''
      if (targetId !== '') {
        event.preventDefault()
        onReferenceOpen?.(targetId, params.get('graph') ?? '')
      }
      setSelectedAssetForToolbar(null)
    }
  }, [onAssetOpenInThread, onDateOpen, onReferenceOpen, positionAssetToolbar])

  // ---------------------------------------------------------------------------
  // Wails drag & drop (Linux WebKitGTK file URI handling)
  // ---------------------------------------------------------------------------

  useEffect(() => {
    const container = editorContainerRef.current
    if (!container) return

    const uriUpload = getWailsUploadFromPath()
    const isWails = !!(uriUpload || getWailsUpload())

    const handleDragOverCapture = (event: DragEvent) => {
      if (!isWails) return
      // Allow dropping on the editor in Wails mode so the drop event actually
      // fires (some WebKitGTK builds skip the drop when dragover isn't
      // prevented on the inner element).
      event.preventDefault()
      event.dataTransfer && (event.dataTransfer.dropEffect = 'copy')
    }

    const handleDragEnterCapture = (event: DragEvent) => {
      if (!isWails) return
      event.preventDefault()
    }

    const showDiag = (parts: string[]) => {
      const id = ++dropDiagIdRef.current
      setDropDiags((prev) => [...prev, { id, message: parts.join(' | '), timestamp: new Date() }])
    }

    const handleDropCapture = (event: DragEvent) => {
      const uriList = event.dataTransfer?.getData('text/uri-list') ?? ''
      const plainText = event.dataTransfer?.getData('text/plain') ?? ''
      const htmlText = event.dataTransfer?.getData('text/html') ?? ''
      const types = event.dataTransfer ? Array.from(event.dataTransfer.types) : []

      const diagParts: string[] = []
      diagParts.push(`types=[${types.join(', ')}]`)
      diagParts.push(`uriList=${uriList ? '"' + uriList.slice(0, 200) + '"' : 'null'}`)
      diagParts.push(`plain=${plainText ? '"' + plainText.slice(0, 200) + '"' : 'null'}`)
      diagParts.push(`html=${htmlText ? '"' + htmlText.slice(0, 200) + '"' : 'null'}`)
      diagParts.push(`wails=${isWails}`)

      // Files no tool claims never reach Editor.js (its drop handling matches
      // tools by paste config, and only the image tool declares one), so a
      // dropped PDF used to do nothing. Insert it as an embed block here.
      // Propagation is left alone: a mixed drop still lets Editor.js add the
      // images alongside.
      if (uriList.trim() === '') {
        const embedFiles = Array.from(event.dataTransfer?.files ?? []).filter(
          (file) => !file.type.startsWith('image/'),
        )
        if (embedFiles.length > 0) {
          event.preventDefault()
          void insertEmbedFiles(embedFiles)
        }
      }

      if (!isWails) return

      // --- Extract file:// URIs from data transfer formats ---
      let fileURIs: string[] = []

      // 1. text/uri-list — the canonical GNOME/KDE format.
      if (uriList.trim()) {
        const uris = uriList
          .split('\n')
          .map((u) => u.trim())
          .filter((u) => u.startsWith('file://'))
        fileURIs.push(...uris)
      }

      // 2. raw paths from text/plain
      if (!fileURIs.length && plainText.trim()) {
        const lines = plainText
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.length > 0)
        for (const line of lines) {
          if (line.startsWith('/') && hasImageExtension(line)) {
            fileURIs.push('file://' + line)
          }
        }
      }

      // 3. extract paths from text/html
      if (!fileURIs.length && htmlText.trim()) {
        fileURIs.push(...extractPathsFromHTML(htmlText))
      }

      if (fileURIs.length === 0) return

      event.preventDefault()
      event.stopPropagation()

      const editorInstance = editorRef.current
      if (!editorInstance) {
        diagParts.push('action=editor-null')
        showDiag(diagParts)
        return
      }

      const imageURIs = fileURIs.filter((uri) => {
        try {
          return hasImageExtension(decodeURIComponent(uri))
        } catch {
          return false
        }
      })
      const otherURIs = fileURIs.filter((uri) => !imageURIs.includes(uri))
      const docPath = documentPathRef.current
      diagParts.push(`action=upload ${imageURIs.length} image(s), ${otherURIs.length} file(s)`)
      showDiag(diagParts)

      void (async () => {
        suppressEmitRef.current = true
        try {
          for (const uri of imageURIs) {
            try {
              const url = await uriUpload!(uri, docPath ?? '')
              // The image tool renders only from `file.url`, so a bare `{ url }`
              // would land as an empty "Select an Image" block.
              insertBlock('image', imageBlockData(url))
            } catch (error) {
              // eslint-disable-next-line no-console
              console.error('[flow] Linux image drop failed', { uri, error })
              showDiag([...diagParts, `upload-error=${String(error)}`])
            }
          }
          for (const uri of otherURIs) {
            try {
              const url = await uriUpload!(uri, docPath ?? '')
              const decoded = uri.startsWith('file://') ? decodeURIComponent(uri.slice('file://'.length)) : decodeURIComponent(uri)
              const fileName = decoded.split('/').pop() ?? decoded
              // Same rule as the browser drop path: PDFs read inline, every
              // other document becomes an attachment card.
              const block = embedBlockForFile({ name: fileName }, url)
              insertBlock(block.type, block.data)
            } catch (error) {
              // eslint-disable-next-line no-console
              console.error('[flow] Linux file drop failed', { uri, error })
              showDiag([...diagParts, `upload-error=${String(error)}`])
            }
          }
        } finally {
          suppressEmitRef.current = false
          // Emit once after the whole batch of programmatic insertions.
          emitLiveEditor()
        }
      })()
    }

    const handlePasteCapture = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []).filter(
        (file) => !file.type.startsWith('image/'),
      )
      if (files.length === 0) return
      event.preventDefault()
      void insertEmbedFiles(files)
    }

    container.addEventListener('dragover', handleDragOverCapture, { capture: true })
    container.addEventListener('dragenter', handleDragEnterCapture, { capture: true })
    container.addEventListener('drop', handleDropCapture, { capture: true })
    container.addEventListener('paste', handlePasteCapture, { capture: true })
    return () => {
      container.removeEventListener('dragover', handleDragOverCapture, { capture: true })
      container.removeEventListener('dragenter', handleDragEnterCapture, { capture: true })
      container.removeEventListener('drop', handleDropCapture, { capture: true })
      container.removeEventListener('paste', handlePasteCapture, { capture: true })
    }
  }, [emitNow, emitLiveEditor, insertBlock, insertEmbedFiles])

  // ---------------------------------------------------------------------------
  // Asset toolbar repositioning
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (selectedAssetForToolbar === null) {
      return
    }

    const container = editorContainerRef.current
    const anchor = selectedAssetAnchorRef.current
    if (container === null || anchor === null) {
      return
    }

    let raf: number | null = null
    const syncPosition = () => {
      if (!anchor.isConnected) {
        selectedAssetAnchorRef.current = null
        setSelectedAssetForToolbar(null)
        return
      }
      positionAssetToolbar(anchor, selectedAssetForToolbar.href, selectedAssetForToolbar.name)
    }

    const handleScroll = () => {
      if (raf !== null) return
      raf = window.requestAnimationFrame(() => {
        raf = null
        syncPosition()
      })
    }

    window.addEventListener('resize', handleScroll)
    container.addEventListener('scroll', handleScroll, { passive: true })

    return () => {
      if (raf !== null) window.cancelAnimationFrame(raf)
      window.removeEventListener('resize', handleScroll)
      container.removeEventListener('scroll', handleScroll)
    }
  }, [positionAssetToolbar, selectedAssetForToolbar])

  // ---------------------------------------------------------------------------
  // Date picker
  // ---------------------------------------------------------------------------

  function handleDateRequest() {
    setDatePickerOpen(true)
  }
  void handleDateRequest // wired into the toolbox by the task-3 tools layer

  function handleDateSelect(date: Date | undefined) {
    setDatePickerOpen(false)
    const editorInstance = editorRef.current
    if (!date || !editorInstance) return
    // Insert the ISO date at the caret of the current block.
    const holder = editorHolderRef.current
    holder?.focus()
    const selection = window.getSelection()
    if (selection && selection.rangeCount > 0) {
      document.execCommand('insertText', false, date.toISOString().slice(0, 10))
    }
  }

  // ---------------------------------------------------------------------------
  // Imperative handle — the durability-critical API
  // ---------------------------------------------------------------------------

  /** Serialize the live editor, refresh the last-good refs, and notify the
   *  parent. Resolves with the fresh content so a flush path can persist
   *  exactly what it just read. */
  const snapshotEditor = useCallback(async (editorInstance: EditorJS): Promise<{ markdown: string; blocks: FlowBlock[] }> => {
    try {
      const saved = await editorInstance.save()
      const savedBlocks = canonicalizeSavedBlocks(saved)
      const markdown = withTrailingNewline(blocksToMarkdown(savedBlocks))
      lastGoodMarkdownRef.current = markdown
      lastGoodBlocksRef.current = savedBlocks
      lastEmittedRef.current = markdown
      lastEmittedBlocksRef.current = serializeBlocks(savedBlocks)
      setIsEmpty(isDocumentEmpty(savedBlocks))
      onChangeRef.current(markdown, savedBlocks)
      return { markdown, blocks: savedBlocks }
    } catch {
      // Serialization failed: last-good stays authoritative; nothing lost.
      return { markdown: lastGoodMarkdownRef.current, blocks: lastGoodBlocksRef.current }
    }
  }, [])

  /** Fire-and-forget form of {@link snapshotEditor}. */
  const refreshLastGood = useCallback((editorInstance: EditorJS): void => {
    void snapshotEditor(editorInstance)
  }, [snapshotEditor])

  useImperativeHandle(ref, () => ({
    flush: async () => {
      // Await the live serialization. A click can follow a keystroke before
      // Editor.js's own change observer (and therefore the debounced emit and
      // the snapshot refs) has run, so a flush path that read the last snapshot
      // here would persist the previous content and drop the newest block.
      cancelPendingEmit()
      const editorInstance = editorRef.current
      if (!editorInstance) {
        return { markdown: lastGoodMarkdownRef.current, blocks: lastGoodBlocksRef.current }
      }
      return snapshotEditor(editorInstance)
    },
    getMarkdown: () => {
      // The caller (a flush/navigation path) is about to persist the live
      // document, so the deferred onChange must not fire later against a
      // different document.
      cancelPendingEmit()
      const editorInstance = editorRef.current
      if (!editorInstance) return lastGoodMarkdownRef.current
      // Return last-good markdown immediately; serialization is async, so the
      // freshest content is emitted to the parent (which triggers a save of
      // the returned markdown) and lastGoodMarkdownRef is updated for the
      // next flush.
      refreshLastGood(editorInstance)
      return lastGoodMarkdownRef.current
    },
    getBlocks: () => {
      // Canonical content for the save payload: last-good blocks immediately;
      // a fresh serialization is scheduled and emitted for the next flush.
      cancelPendingEmit()
      const editorInstance = editorRef.current
      if (!editorInstance) return lastGoodBlocksRef.current
      refreshLastGood(editorInstance)
      return lastGoodBlocksRef.current
    },
    getDocText: () => {
      return editorHolderRef.current?.textContent ?? ''
    },
    getSearchCount: () => {
      return searchCountRef.current
    },
  }), [cancelPendingEmit, refreshLastGood, snapshotEditor])

  return (
    <div className={className ?? 'box-border h-full w-full overflow-y-hidden overflow-x-hidden flex flex-col bg-background text-foreground'}>
      <DropDiagBanner
        messages={dropDiags}
        onClose={(id) => setDropDiags((prev) => prev.filter((d) => d.id !== id))}
        onCloseAll={() => setDropDiags([])}
      />
      <div
        ref={editorContainerRef}
        className="relative w-full flex-1 box-border overflow-y-auto codex-editor-wrapper"
        onClickCapture={handleEditorClickCapture}
      >
        {isEmpty && placeholder ? (
          <div className="flow-editor-placeholder pointer-events-none absolute left-4 top-4 text-sm text-muted-foreground select-none" aria-hidden="true">
            {placeholder}
          </div>
        ) : null}
        <div
          ref={editorHolderRef}
          aria-label={ariaLabel}
          className="flow-editor-content box-border min-h-full py-4 outline-hidden outline-0"
          onPointerDownCapture={(event: ReactPointerEvent<HTMLDivElement>) => {
            // Keep first-click focus behavior snappy: Editor.js handles caret
            // placement itself; we only ensure the container has focus.
            if (event.button > 0) return
          }}
        />
      </div>
      <Dialog open={datePickerOpen} onOpenChange={(open) => { if (!open) handleDateSelect(undefined) }}>
        <DialogContent className="w-auto p-0 overflow-hidden">
          <DialogTitle className="sr-only">Pick a date</DialogTitle>
          <Calendar
            mode="single"
            onSelect={handleDateSelect}
          />
        </DialogContent>
      </Dialog>
    </div>
  )
})
