import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import EditorJS from '@editorjs/editorjs'
import Undo from 'editorjs-undo'

import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { InlineReference } from '../../types'
import { createFlowImageUploader, getWailsUpload, getWailsUploadFromPath } from '../../lib/imageUploader'
import { hasImageExtension } from './image-utils'
import { embedBlockForFile, imageBlockData } from './blocktools/embedBlock'
import { DropDiagBanner } from './ui/drop-diag-banner'
import type { DropDiagEntry } from './ui/drop-diag-banner'
import { markdownToBlocks, blocksToMarkdown, type FlowBlock } from '../../blockEditor/markdownCodec'
import { cloneBlocks } from '../../blockEditor/blockData'
import { headingIdFromText } from '../../lib/docUtils'
import { resolveReferenceBlocks, unresolveReferenceBlocks } from '../../blockEditor/referenceLinks'
import { applySearchHighlight, clearSearchHighlight } from './searchHighlightDom'
import { createFlowEditorTools } from './editorTools'
import { closeAllInlinePickers } from './blocktools/inlinePickerScope'
import type { BlockPinController } from './blocktools/BlockPinTune'
import { loadPinnedBlockIds, pinBlock, unpinBlock } from '../../lib/api'
import { documentBlocksContentKey } from '../../lib/saveGate'
import { openExternalLink } from '../../lib/openExternalLink'
import {
  clearBlockScrollTarget,
  currentBlockScrollTarget,
  subscribeBlockScrollTarget,
} from '../../lib/blockScrollTarget'
import {
  clearAttachmentFocusTarget,
  currentAttachmentFocusTarget,
  subscribeAttachmentFocusTarget,
} from '../../lib/attachmentFocusTarget'
import { ReferenceAutocomplete } from './blocktools/ReferenceAutocomplete'
import { BlockCaretNavigation } from './blocktools/blockCaretNavigation'
import { decorateListItems, insertListItemImage } from './blocktools/ListItem'
import { insertTableCellImage, insertTableCellSlashList } from './blocktools/FlowTable'
import { installInlineImageResize } from './blocktools/inlineImageResize'
import { applyBlockIndent, nextBlockIndent, resolveBlockIndentKey, stampBlockIndents } from './blocktools/BlockIndentTune'
import { blockStyleShortcutFor, blockStyleTarget, type BlockStyleShortcut } from './blocktools/blockStyleShortcuts'
import { markdownShortcutData, markdownShortcutFor } from './blocktools/markdownShortcuts'
import { formatClock, SlashMenu, writeDatedEntry } from './blocktools/SlashMenu'
import { datesWithEntries, toISODateString } from '../../lib/dateEntries'
import { loadCalendarDocuments } from '../../lib/api'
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
// Pause after the last keystroke before the parent is told about the change.
// Saving never waits for this timer (flush paths read the live editor), so a
// longer pause only cuts repeated save + markdown serialization while typing.
export const DOC_CHANGE_EMIT_DELAY_MS = 250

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
  /** Stable document id pins are keyed on ("home" for the Home surface).
   *  When absent, the Pin/Unpin menu entry is inert. */
  pinDocumentId?: string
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
  /** True when user edits arrived since the last successful snapshot, or an
   *  emit/metadata save is still pending. Navigation flush paths use this to
   *  skip the expensive Editor.js serialization when nothing changed. */
  hasPendingChanges?: () => boolean
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

function sameMonth(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()
}

/**
 * The entry month worth opening on: the closest day at or after today, or the
 * most recent one when every entry is in the past. Null for an empty list.
 */
function nearestEntryDate(entries: Date[], today: Date): Date | null {
  if (entries.length === 0) return null
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  const upcoming = entries
    .filter((date) => date.getTime() >= todayStart)
    .sort((a, b) => a.getTime() - b.getTime())
  if (upcoming.length > 0) return upcoming[0]
  return entries.slice().sort((a, b) => b.getTime() - a.getTime())[0]
}

/** Stable key for comparing block content without re-serializing every render. */
function serializeBlocks(blocks: FlowBlock[]): string {
  return JSON.stringify(blocks ?? [])
}

/**
 * Put each rendered block's durable `flowBlock.blockId` onto its DOM node. The
 * editor's own `data-id` is regenerated per mount, so it cannot be a scroll
 * target; this attribute is what the Pinned page navigation looks up.
 */
/**
 * Pin a block, tolerating the short window between the save that stores its
 * freshly minted `flowBlock` metadata and the pin request: the API validates
 * the block against stored JSON, so an immediate pin can see a 404 until that
 * save lands.
 */
async function pinBlockWithRetry(documentId: string, blockId: string): Promise<void> {
  // The first pin on an untouched block also persists its freshly minted
  // metadata; allow the debounced save to land before giving up.
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await pinBlock(documentId, blockId)
      return
    } catch (error) {
      const status = (error as { status?: number }).status
      if (status !== 404 || attempt === 7) throw error
      await new Promise((resolve) => window.setTimeout(resolve, 250))
    }
  }
}

const PINNED_MARKER_HTML =
  '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>'

/**
 * Show or hide the little pin at the start of each pinned block. Kept in the
 * DOM (rather than a CSS pseudo-element) so it can carry a title and follow
 * the same state updates as the menu entry.
 */
function syncPinnedBlockDecorations(holder: HTMLElement | null, pinnedIds: Set<string>): void {
  if (holder === null) return
  holder.querySelectorAll<HTMLElement>('.ce-block[data-flow-block-id]').forEach((block) => {
    const blockId = block.dataset.flowBlockId ?? ''
    const pinned = pinnedIds.has(blockId)
    block.classList.toggle('flow-block-pinned', pinned)
    const existing = block.querySelector<HTMLElement>(':scope > .flow-pinned-block-marker')
    if (pinned && existing === null) {
      const marker = document.createElement('span')
      marker.className = 'flow-pinned-block-marker'
      marker.title = 'Pinned block'
      marker.dataset.flowPinnedMarker = ''
      marker.innerHTML = PINNED_MARKER_HTML
      block.appendChild(marker)
    } else if (!pinned && existing !== null) {
      existing.remove()
    }
  })
}

function stampBlockIds(holder: HTMLElement, blocks: FlowBlock[]): void {
  const elements = holder.querySelectorAll<HTMLElement>('.ce-block')
  elements.forEach((element, index) => {
    const tune = blocks[index]?.tunes?.['flowBlock'] as { blockId?: unknown } | undefined
    const blockId = tune?.blockId
    if (typeof blockId === 'string' && blockId !== '') {
      element.dataset.flowBlockId = blockId
    }
  })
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

/**
 * Caret stashes for "where the writer left": the caret position last seen in
 * each document, remembered for this app session only (Home has no path, so it
 * gets a stable key shared by its center, rail and thread editors).
 */
const HOME_CARET_KEY = '__flow-home__'
const lastCaretByDocument = new Map<string, { blockIndex: number; offset: number }>()
// Bound the session cache: a large workspace can produce one entry per document
// opened, and only recently visited documents are worth restoring. Oldest
// entries fall out once the cap is reached.
const MAX_REMEMBERED_CARETS = 256

function rememberCaretPosition(key: string, caret: { blockIndex: number; offset: number }): void {
  lastCaretByDocument.delete(key)
  lastCaretByDocument.set(key, caret)
  if (lastCaretByDocument.size <= MAX_REMEMBERED_CARETS) return
  const oldest = lastCaretByDocument.keys().next().value
  if (oldest !== undefined) lastCaretByDocument.delete(oldest)
}

function caretKeyForDocument(documentPath: string | undefined): string {
  return documentPath ?? HOME_CARET_KEY
}

/**
 * The caret the selection is sitting on, in editor coordinates: which block
 * (index among `.ce-block`s) and how many characters into its text. Null when
 * the selection is collapsed outside the editor or is not a plain caret (a
 * highlight keeps the stashed position untouched).
 */
function readCaretPosition(holder: HTMLElement): { blockIndex: number; offset: number } | null {
  const selection = window.getSelection()
  if (selection === null || selection.rangeCount === 0 || !selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  const node = range.startContainer
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  const block = element?.closest?.('.ce-block')
  if (!(block instanceof HTMLElement) || !holder.contains(block)) return null
  const blocks = Array.from(holder.querySelectorAll<HTMLElement>('.ce-block'))
  const blockIndex = blocks.indexOf(block)
  if (blockIndex < 0) return null
  const before = document.createRange()
  before.selectNodeContents(block)
  before.setEnd(range.startContainer, range.startOffset)
  return { blockIndex, offset: before.toString().length }
}

/**
 * Whether this editor can take focus without interrupting another writer.
 * Panes mount in batches (a restoring thread stack, the hidden center Home
 * while a graph is on screen), and none of them may pull the caret out of the
 * field the user is already in.
 */
function canTakeEditorFocus(holder: HTMLElement): boolean {
  if (holder.getClientRects().length === 0) return false
  const active = document.activeElement
  if (active === null || active === document.body) return true
  if (holder.contains(active)) return true
  if (active instanceof HTMLElement) {
    if (active.isContentEditable) return false
    const tag = active.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false
    if (active.closest('[role="dialog"]') !== null) return false
  }
  return true
}

/**
 * Put DOM focus on the input that now holds the caret, so the native caret is
 * actually drawn (Editor.js's caret API selects a range but leaves focus where
 * it was). Scrolling stays with the surrounding pane: the caret was already
 * scrolled into view by Editor.js, and `preventScroll` keeps the browser from
 * jumping the whole document instead.
 */
function focusCaretEditable(): void {
  const selection = window.getSelection()
  const node = selection?.anchorNode ?? null
  const element = node === null
    ? null
    : node.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node.parentElement
  const editable = element?.closest<HTMLElement>('[contenteditable="true"], textarea, input') ?? null
  if (editable === null) return
  if (document.activeElement !== editable) editable.focus({ preventScroll: true })
  if (typeof editable.scrollIntoView === 'function') editable.scrollIntoView({ block: 'nearest' })
}

export const RichTextEditor = memo(forwardRef<RichTextEditorHandle, RichTextEditorProps>(function RichTextEditor(
  { value, blocks, onChange, ariaLabel, className, inlineReferences, referenceLookupGraph, onReferenceOpen, onDateOpen, onAssetOpenInThread, scrollToHeadingSlug, onScrollCompleted, documentPath, pinDocumentId, searchQuery = "", searchIndex = 0 }: RichTextEditorProps,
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
  // The document whose caret this instance has already placed, and the count of
  // content renders in flight (a placement must never target the blocks of the
  // document that is being replaced).
  const caretPlacedKeyRef = useRef<string | null>(null)
  const contentRenderingRef = useRef(0)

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

  // Pin state for this document. The set is loaded from the API and then kept
  // current optimistically by the block tune's toggle.
  const pinDocumentIdRef = useRef(pinDocumentId)
  pinDocumentIdRef.current = pinDocumentId
  const pinnedBlockIdsRef = useRef<Set<string>>(new Set())
  const pinController = useRef<BlockPinController>({
    isPinned: (blockId) => pinnedBlockIdsRef.current.has(blockId),
    toggle: async (blockId, nextPinned) => {
      const documentId = pinDocumentIdRef.current
      if (documentId === undefined || documentId === '') return false
      if (nextPinned) {
        // Save the block id first: opening a document no longer autosaves
        // metadata, so an untouched block may not exist in the store yet.
        metadataSaveRequestedRef.current = true
        emitLiveEditorRef.current()
        await pinBlockWithRetry(documentId, blockId)
        pinnedBlockIdsRef.current.add(blockId)
      } else {
        await unpinBlock(documentId, blockId)
        pinnedBlockIdsRef.current.delete(blockId)
      }
      syncPinnedBlockDecorations(editorHolderRef.current, pinnedBlockIdsRef.current)
      window.dispatchEvent(new Event('flow:pins-changed'))
      return nextPinned
    },
    metadataMinted: (blockId, blockIndex) => {
      const holder = editorHolderRef.current
      const block = holder?.querySelectorAll<HTMLElement>('.ce-block')[blockIndex]
      if (block === undefined) return
      block.dataset.flowBlockId = blockId
    },
  }).current

  useEffect(() => {
    pinnedBlockIdsRef.current = new Set()
    if (pinDocumentId === undefined || pinDocumentId === '') return
    let cancelled = false
    void loadPinnedBlockIds(pinDocumentId)
      .then((ids) => {
        if (cancelled) return
        pinnedBlockIdsRef.current = new Set(ids)
        syncPinnedBlockDecorations(editorHolderRef.current, pinnedBlockIdsRef.current)
      })
      .catch(() => {
        // Pin state is progressive: an unreachable pins endpoint leaves the
        // menu showing "Pin block" and does not block editing.
      })
    return () => {
      cancelled = true
    }
  }, [pinDocumentId])

  // The markdown this editor most recently emitted (echo-skip marker) and the
  // last markdown known to be good for durability (returned by getMarkdown()
  // even while a serialization is in flight).
  const lastEmittedRef = useRef(value)
  const lastGoodMarkdownRef = useRef(value)
  // Block-JSON echo-skip markers (the canonical content channel).
  const lastEmittedBlocksRef = useRef<string>(serializeBlocks(blocks ?? markdownToBlocks(value)))
  // User-visible content last emitted/pushed, ignoring freshly minted metadata.
  const lastEmittedContentKeyRef = useRef<string>(documentBlocksContentKey(blocks ?? markdownToBlocks(value)))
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
  // Set once the live-emit helper exists. Pin uses it to persist freshly
  // minted block metadata before asking the server to pin the block.
  const emitLiveEditorRef = useRef<() => void>(() => {})
  // Pin explicitly persists freshly minted block metadata; ordinary renders
  // skip metadata-only changes so opening a document never saves it.
  const metadataSaveRequestedRef = useRef(false)

  // Edit-activity tracking so flush paths can skip the full Editor.js
  // serialization when the writer has not touched the document since the last
  // snapshot. `input` events mark keystrokes immediately (Editor.js's own
  // change observer is debounced); capturing the generation before a snapshot
  // keeps a save that overlaps new input from looking clean.
  const editGenerationRef = useRef(0)
  const lastSnapshotGenerationRef = useRef(0)

  const inlineReferenceRenderKey = useMemo(
    () => createInlineReferenceRenderKey(inlineReferences),
    [inlineReferences],
  )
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
  const nextReferenceCandidates = useMemo(
    () => (inlineReferences ?? []).map((reference) => ({
      id: reference.targetId,
      title: reference.targetTitle,
      graph: reference.targetGraph,
    })),
    [inlineReferences],
  )
  const syncedInlineReferencesRef = useRef<InlineReference[] | undefined>(undefined)
  if (inlineReferences !== syncedInlineReferencesRef.current) {
    syncedInlineReferencesRef.current = inlineReferences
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
   * Serialize every content render through one chain.
   *
   * Editor.js's `Blocks.render()` is asynchronous and destructive: it disables
   * change observation, awaits `BlockManager.clear()`, then inserts the new
   * blocks. Two `render()` calls that overlap therefore interleave their
   * clear/insert phases and every block is inserted twice — which is exactly
   * what happened on load, where the external-push effect (blocks arrived) and
   * the inline-reference effect (references resolved) both rendered the same
   * content in the same commit. The chain makes each render wait for the
   * previous one, and an identical queued render is dropped (the same content
   * and reference set would render the same DOM).
   */
  const renderChainRef = useRef<Promise<void>>(Promise.resolve())
  const lastRenderKeyRef = useRef<string | null>(null)
  const lastRenderInstanceRef = useRef<EditorJS | null>(null)

  /**
   * Put the caret where the writer left this document, or at the start of the
   * page when they have not written in it yet.
   *
   * Runs at most once per document per editor instance (a later autosave echo
   * must not yank the caret back), only after that document's blocks have
   * rendered, and only when the editor can take focus without interrupting
   * another writer. `force` re-places the caret after a render that replaced
   * the blocks under a focused writer (Home loads empty, then its stored blocks
   * arrive): the caret must not vanish with the DOM.
   *
   * This is what replaces the old empty-document hint: an empty page shows a
   * blinking caret at the first block instead of gray text.
   */
  const placeCaretForCurrentDocument = useCallback((editorInstance: EditorJS | null, force = false) => {
    if (editorInstance === null) return
    const holder = editorHolderRef.current
    if (holder === null || contentRenderingRef.current > 0) return
    const key = caretKeyForDocument(documentPathRef.current)
    if (!force && caretPlacedKeyRef.current === key) return
    // Navigation owns the viewport: a TOC jump or an active search highlights
    // and scrolls the document itself, so placing the caret would fight it.
    if (searchStateRef.current.searchQuery.trim() !== '') return
    if (scrollToStateRef.current.scrollToHeadingSlug) return
    if (!canTakeEditorFocus(holder)) return

    caretPlacedKeyRef.current = key
    const target = lastCaretByDocument.get(key) ?? { blockIndex: 0, offset: 0 }
    // Focus the target block's input first: Editor.js's caret API selects a
    // range but leaves focus where it was, and a range inside an unfocused
    // contenteditable draws no caret.
    const block = holder.querySelectorAll<HTMLElement>('.ce-block')[target.blockIndex]
    const input = block?.querySelector<HTMLElement>('[contenteditable="true"], textarea, input') ?? null
    if (input !== null && document.activeElement !== input) input.focus({ preventScroll: true })
    try {
      // `default` carries the offset; `start` would reset it to the block start.
      const placed = editorInstance.caret.setToBlock(target.blockIndex, 'default', target.offset)
      if (!placed) editorInstance.caret.setToFirstBlock('start')
    } catch {
      try {
        editorInstance.caret.setToFirstBlock('start')
      } catch {
        // A block without an editable root (an image-only page) has no caret.
      }
    }
    focusCaretEditable()
  }, [])

  /** Reveal a block requested through the pending-scroll channel. */
  const tryScrollToPendingBlock = useCallback((): void => {
    const target = currentBlockScrollTarget()
    const holder = editorHolderRef.current
    if (target === null || holder === null) return
    // Another document's editor may mount first; only the owner scrolls.
    if (pinDocumentIdRef.current !== target.documentId) return
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(target.blockId)
        : target.blockId
    const block = holder.querySelector<HTMLElement>(`.ce-block[data-flow-block-id="${escaped}"]`)
    if (block === null) return
    block.scrollIntoView({ block: 'center' })
    block.classList.add('flow-block-scroll-flash')
    window.setTimeout(() => block.classList.remove('flow-block-scroll-flash'), 1600)
    clearBlockScrollTarget(target.documentId, target.blockId)
  }, [])

  useEffect(() => subscribeBlockScrollTarget(() => tryScrollToPendingBlock()), [tryScrollToPendingBlock])

  /** Reveal an attachment block requested from the content tree or index. */
  const tryFocusPendingAttachment = useCallback((): void => {
    const target = currentAttachmentFocusTarget()
    const holder = editorHolderRef.current
    if (target === null || holder === null) return
    if (pinDocumentIdRef.current !== target.documentId) return
    const matches = Array.from(
      holder.querySelectorAll<HTMLElement>('[data-flow-pdf-url], [data-flow-attachment-url]'),
    ).filter((element) => (element.dataset.flowPdfUrl ?? element.dataset.flowAttachmentUrl) === target.url)
    const match = matches[target.index] ?? matches[0]
    if (match === undefined) return
    const block = match.closest<HTMLElement>('.ce-block') ?? match
    block.scrollIntoView({ block: 'center' })
    block.classList.add('flow-block-scroll-flash')
    window.setTimeout(() => block.classList.remove('flow-block-scroll-flash'), 1600)
    if (target.highlightId !== undefined && match.dataset.flowPdfUrl !== undefined) {
      match.dispatchEvent(
        new CustomEvent('flow:pdf-focus-highlight', { detail: { highlightId: target.highlightId } }),
      )
    } else {
      const blocks = Array.from(holder.querySelectorAll<HTMLElement>('.ce-block'))
      const index = blocks.indexOf(block)
      if (index >= 0) blockCaretNavigationRef.current?.focusBlock(index)
    }
    clearAttachmentFocusTarget(target.documentId, target.url)
  }, [])

  useEffect(() => subscribeAttachmentFocusTarget(() => tryFocusPendingAttachment()), [tryFocusPendingAttachment])

  useEffect(() => {
    if (!editorReady) return
    tryFocusPendingAttachment()
  }, [editorReady, tryFocusPendingAttachment])

  const renderIntoEditor = useCallback((editorInstance: EditorJS, nextBlocks: FlowBlock[]): Promise<void> => {
    const run = async (): Promise<void> => {
      // A queued render outlives its editor when the host remounts or tears
      // down; rendering into a destroyed instance throws (`Can't find a Block
      // to remove`). Only the live instance may render.
      if (editorRef.current !== editorInstance) return
      // Reference changes are part of the rendered result, so they belong in
      // the identity: same blocks plus the same resolved references is a no-op.
      const key = `${serializeBlocks(nextBlocks)}::${inlineReferenceRenderKeyRef.current}`
      // A remount (StrictMode runs effects twice; a pane can remount too) makes
      // a brand-new Editor.js instance whose holder is empty — the previous
      // instance's key must never suppress its first render.
      if (editorInstance === lastRenderInstanceRef.current && key === lastRenderKeyRef.current) return
      lastRenderInstanceRef.current = editorInstance
      lastRenderKeyRef.current = key
      const holder = editorHolderRef.current
      const hadFocus = holder !== null
        && document.activeElement !== null
        && holder.contains(document.activeElement)
      contentRenderingRef.current += 1
      try {
        await editorInstance.render({
          time: Date.now(),
          // The editor owns whatever objects it renders: some tools (for
          // example `list-item`) write into the data they were given, so a
          // copy keeps those mutations out of the caller's block state.
          blocks: cloneBlocks(resolveReferenceBlocks(nextBlocks, inlineReferencesRef.current)),
        } as never)
      } finally {
        contentRenderingRef.current -= 1
      }
      // The new document is in the DOM: this is the moment its remembered caret
      // (or its first block) can be addressed. A render that replaced the blocks
      // while the writer was focused gets the caret back.
      placeCaretForCurrentDocument(editorInstance, hadFocus)
      // Tag rendered blocks with their durable ids so a pin can scroll here,
      // then satisfy any reveal request that arrived while this render ran.
      if (holder !== null) {
        stampBlockIds(holder, nextBlocks)
        stampBlockIndents(holder, nextBlocks)
        syncPinnedBlockDecorations(holder, pinnedBlockIdsRef.current)
        decorateListItems(holder)
        tryScrollToPendingBlock()
        tryFocusPendingAttachment()
      }
    }
    const next = renderChainRef.current.then(run, run)
    renderChainRef.current = next.catch(() => {})
    return next
  }, [placeCaretForCurrentDocument, tryScrollToPendingBlock, tryFocusPendingAttachment])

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
    const editGeneration = editGenerationRef.current
    void editorInstance.save().then((saved) => {
      lastSnapshotGenerationRef.current = editGeneration
      const savedBlocks = canonicalizeSavedBlocks(saved)
      const markdown = withTrailingNewline(blocksToMarkdown(savedBlocks))
      const contentKey = documentBlocksContentKey(savedBlocks)
      const contentChanged = contentKey !== lastEmittedContentKeyRef.current
      const metadataSaveRequested = metadataSaveRequestedRef.current
      metadataSaveRequestedRef.current = false
      lastEmittedContentKeyRef.current = contentKey
      lastEmittedRef.current = markdown
      lastGoodMarkdownRef.current = markdown
      lastEmittedBlocksRef.current = serializeBlocks(savedBlocks)
      lastGoodBlocksRef.current = savedBlocks
      if (!contentChanged && !metadataSaveRequested) return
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

  emitLiveEditorRef.current = emitLiveEditor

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
    const editGeneration = editGenerationRef.current
    void editorInstance.save().then((saved) => {
      lastSnapshotGenerationRef.current = editGeneration
      const savedBlocks = canonicalizeSavedBlocks(saved)
      lastGoodBlocksRef.current = savedBlocks
      lastGoodMarkdownRef.current = withTrailingNewline(blocksToMarkdown(savedBlocks))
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
  const undoManagerRef = useRef<Undo | null>(null)
  // The arrow-key navigation owns the selection of the blocks that hold no
  // text, so an inserted image can be focused (and indented) from elsewhere.
  const blockCaretNavigationRef = useRef<BlockCaretNavigation | null>(null)
  useEffect(() => {
    const holder = editorHolderRef.current
    if (!holder) return

    suppressEmitRef.current = true
    const referenceAutocomplete = new ReferenceAutocomplete(holder, {
      graph: () => referenceLookupGraphRef.current,
    })
    // `/` at the start of an empty block offers date inserts; the picker
    // command hands its block to the calendar dialog rendered below.
    const slashMenu = new SlashMenu(holder, {
      onRequestDate: (target, range) => handleDateRequest(target, range),
      onInsertBlock: (block, target) => replaceEmptyBlockWith(target, block.type, block.data),
      onInsertImage: (target) => requestSlashImage(target),
    })
    // Tab / Shift+Tab indents the block under the caret — table, image, diagram,
    // code, quote, paragraph alike. List items keep Tab for their own nesting,
    // and editor chrome outside a block's content keeps its focus handling; both
    // are filtered out in `resolveBlockIndentKey`.
    const handleIndentKey = (event: KeyboardEvent): void => {
      const indent = resolveBlockIndentKey(event, holder)
      if (indent === null) return
      event.preventDefault()
      event.stopPropagation()
      applyBlockIndent(indent.content, indent.to)
      const index = Array.from(holder.querySelectorAll('.ce-block')).indexOf(indent.block)
      if (index >= 0) editorRef.current?.blocks.getBlockByIndex(index)?.dispatchChange()
    }
    holder.addEventListener('keydown', handleIndentKey, true)

    // ── Keyboard parity with Confluence / Docmost ───────────────────────────

    /** Apply a block-style chord (paragraph/headings/lists/quote/code) to the
     *  block under the caret, preserving its inline text through Editor.js's
     *  conversionConfig. */
    const applyBlockStyle = (shortcut: BlockStyleShortcut): void => {
      const editorInstance = editorRef.current
      if (editorInstance === null) return
      const index = editorInstance.blocks.getCurrentBlockIndex()
      if (index < 0) return
      const block = editorInstance.blocks.getBlockByIndex(index)
      if (block === undefined) return
      const item = block.holder.querySelector<HTMLElement>('.flow-list-item')
      const depth = Number(item?.dataset.depth ?? 0) || 0
      const target = blockStyleTarget(shortcut, depth)
      suppressEmitRef.current = true
      void editorInstance.blocks.convert(block.id, target.type, target.data as never)
        .then(() => {
          suppressEmitRef.current = false
          try {
            editorInstance.caret.setToBlock(index, 'end')
          } catch {
            // Blocks without an editable root have no caret target.
          }
          emitLiveEditor()
        })
        .catch((error: unknown) => {
          suppressEmitRef.current = false
          // eslint-disable-next-line no-console
          console.error('[flow] block style shortcut failed', { shortcut, error })
        })
    }

    const handleBlockStyleShortcut = (event: KeyboardEvent): void => {
      if (!(event.target instanceof Node) || !holder.contains(event.target)) return
      const shortcut = blockStyleShortcutFor(event)
      if (shortcut === null) return
      event.preventDefault()
      event.stopPropagation()
      applyBlockStyle(shortcut)
    }

    /** Markdown marker + Space at the start of an empty paragraph becomes the
     *  matching block, the way Confluence and Docmost do it. */
    /** Ctrl/Cmd+Shift+S toggles `<s>` on the selection. Editor.js only wires
     *  an inline tool's shortcut once its toolbar has opened, so a keyboard-only
     *  selection would miss the first press; this keeps the chord reliable. */
    const handleStrikeShortcut = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return
      if (event.key.toLowerCase() !== 's') return
      const selection = window.getSelection()
      if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return
      const range = selection.getRangeAt(0)
      const container = range.commonAncestorContainer
      const element = container instanceof HTMLElement ? container : container.parentElement
      if (element === null || !holder.contains(element)) return
      event.preventDefault()
      event.stopPropagation()
      const existing = element.closest('s')
      if (existing !== null && holder.contains(existing)) {
        existing.replaceWith(...Array.from(existing.childNodes))
      } else {
        const wrapper = document.createElement('s')
        wrapper.appendChild(range.extractContents())
        range.insertNode(wrapper)
        const wrapped = document.createRange()
        wrapped.selectNodeContents(wrapper)
        selection.removeAllRanges()
        selection.addRange(wrapped)
      }
      const editorInstance = editorRef.current
      editorInstance?.blocks.getBlockByIndex(editorInstance.blocks.getCurrentBlockIndex())?.dispatchChange()
    }

    const handleMarkdownShortcut = (event: KeyboardEvent): void => {
      if (event.key !== ' ' || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return
      const target = event.target
      if (!(target instanceof HTMLElement) || !holder.contains(target)) return
      const paragraph = target.closest<HTMLElement>('.ce-paragraph')
      if (paragraph === null || !paragraph.isContentEditable) return
      const selection = window.getSelection()
      if (selection === null || selection.rangeCount === 0 || !selection.isCollapsed) return
      const range = selection.getRangeAt(0)
      if (!paragraph.contains(range.startContainer)) return
      // The caret must sit at the end of the marker, and the marker alone is
      // the block's whole text.
      const after = range.cloneRange()
      after.selectNodeContents(paragraph)
      after.setStart(range.startContainer, range.startOffset)
      if (after.toString() !== '') return
      const shortcut = markdownShortcutFor(paragraph.textContent ?? '')
      if (shortcut === null) return
      event.preventDefault()
      event.stopPropagation()
      const index = blockIndexForElement(paragraph)
      const { type, data } = markdownShortcutData(shortcut)
      replaceEmptyBlockWith(paragraph, type, data)
      // A divider has no caret of its own: start a paragraph underneath it.
      if (shortcut.type === 'delimiter' && index >= 0) {
        const editorInstance = editorRef.current
        if (editorInstance !== null) {
          editorInstance.blocks.insert('paragraph', { text: '' }, undefined, index + 1, false)
          editorInstance.caret.setToBlock(index + 1, 'start')
          emitLiveEditor()
        }
      }
    }

    const requestUndoSnapshot = (): void => {
      undoManagerRef.current?.registerChange()
    }
    const handleUndoSnapshot = (): void => {
      requestUndoSnapshot()
    }
    let lastDeleteAt = 0
    let hasPendingUserEdit = false
    let pendingEditTimer: number | null = null
    const markPendingUserEdit = (): void => {
      hasPendingUserEdit = true
      if (pendingEditTimer !== null) window.clearTimeout(pendingEditTimer)
      pendingEditTimer = window.setTimeout(() => {
        hasPendingUserEdit = false
        pendingEditTimer = null
      }, 250)
    }
    const handleBeforeInputForUndo = (event: Event): void => {
      const target = event.target
      if (!(target instanceof Element) || target.closest('[contenteditable="true"]') === null) return
      markPendingUserEdit()
      const inputEvent = event as InputEvent
      if (!inputEvent.inputType.startsWith('delete')) {
        lastDeleteAt = 0
        return
      }
      const now = performance.now()
      if (now - lastDeleteAt > 500) requestUndoSnapshot()
      lastDeleteAt = now
    }
    const handleUndoShortcut = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return
      const target = event.target
      if (!(target instanceof Element) || target.closest('[contenteditable="true"]') === null) return
      const key = event.key.toLowerCase()
      const isUndo = key === 'z' && !event.shiftKey
      const isRedo = (key === 'z' && event.shiftKey) || (key === 'y' && !event.shiftKey)
      if (!isUndo && !isRedo) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (isRedo) {
        void undoManagerRef.current?.redo()
        return
      }
      void (async () => {
        if (hasPendingUserEdit) {
          hasPendingUserEdit = false
          requestUndoSnapshot()
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
        }
        await undoManagerRef.current?.undo()
      })()
    }
    holder.addEventListener('flow:editor-undo-snapshot', handleUndoSnapshot)
    holder.addEventListener('beforeinput', handleBeforeInputForUndo, true)
    holder.addEventListener('keydown', handleUndoShortcut, true)
    holder.addEventListener('keydown', handleBlockStyleShortcut)
    holder.addEventListener('keydown', handleMarkdownShortcut)
    holder.addEventListener('keydown', handleStrikeShortcut)
    // Mark user edits as they land: Editor.js's own change observer is
    // debounced, so a click right after typing must still see pending content.
    const markEdited = (): void => {
      editGenerationRef.current += 1
    }
    holder.addEventListener('input', markEdited, true)
    // Editor.js's own official tools and our local tools don't satisfy the
    // strict `ToolConstructable` type (e.g. render signature variance), but
    // they are the documented, working integrations — cast the config.
    const tools = createFlowEditorTools({
      getDocumentPath,
      referenceDocuments: referenceCandidatesRef.current,
      referenceGraph: () => referenceLookupGraphRef.current,
      // Reuse the asset viewer the thread panel already opens PDFs with.
      openPDFInPanel: (url, name) => onAssetOpenInThreadRef.current?.(url, name, 'pdf'),
      pinController,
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
        'underline',
        'textColor',
      ],
      tools,
      // Global tunes: every block (including paragraph and the built-in tools)
      // gets a durable id/creation time with Pin/Unpin, plus an indent level.
      tunes: ['flowBlock', 'flowIndent'],
      onChange: () => {
        if (suppressEmitRef.current) return
        editGenerationRef.current += 1
        const current = editorRef.current
        if (!current) return
        decorateListItems(holder)
        // Durability refs first: a flush path that runs before the debounced
        // emit (typing then immediately switching documents) has to read the
        // newest content, not the previous snapshot.
        refreshSnapshotRefs(current)
        if (emitTimerRef.current !== null) return
        emitTimerRef.current = window.setTimeout(() => flushPendingEmit(current), DOC_CHANGE_EMIT_DELAY_MS)
      },
      // No placeholder: an empty page shows the caret, and Editor.js only knows
      // how to put a hint on the first block (which collided with the block
      // controls and read as content).
      placeholder: '',
      minHeight: 40,
    })

    editorRef.current = instance

    // Arrow keys reach the blocks that hold no text (images, diagrams, PDFs,
    // dividers): the caret enters an image at its start, leaves it at its end,
    // and Backspace removes the block that was reached this way.
    const blockCaretNavigation = new BlockCaretNavigation(holder, {
      caretTo: (index, position) => {
        const editorInstance = editorRef.current
        if (editorInstance === null) return
        try {
          editorInstance.caret.setToBlock(index, position)
        } catch {
          return
        }
        focusCaretEditable()
      },
      deleteBlock: (index) => {
        editorRef.current?.blocks.delete(index)
      },
      // Typing on a selected image opens a text line above it and puts the
      // first character there, so the caret in front of a media block is a
      // real place to write. The block insert focuses the new line; the caret
      // then goes to its end so typing continues after the character.
      insertTextBlock: (index, position, text) => {
        const editorInstance = editorRef.current
        if (editorInstance === null) return
        const target = position === 'before' ? index : index + 1
        const safeText = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        editorInstance.blocks.insert('paragraph', { text: safeText } as never, undefined, target, true)
        // Editor.js finishes the insert on its own queue: place the caret on
        // the next tick, once the new block is in the DOM.
        window.setTimeout(() => {
          try {
            editorInstance.caret.setToBlock(target, 'end')
          } catch {
            // A caret needs a text block; this one may already be gone.
          }
        }, 0)
      },
      // Tab / Shift+Tab on a selected image or diagram: the same level the
      // `flowIndent` tune writes, so a nested image stays an item of the list.
      indentBlock: (index, delta) => {
        const editorInstance = editorRef.current
        const element = Array.from(holder.querySelectorAll<HTMLElement>('.ce-block'))[index]
        if (editorInstance === null || element === undefined) return
        // The same outliner rule as Tab in a block's own text: the level under
        // the block above, so a picture clicked and indented lands under the
        // list item it follows instead of moving one step past it.
        const next = nextBlockIndent(holder, element, delta)
        if (next === null) return
        applyBlockIndent(next.content, next.to)
        editorInstance.blocks.getBlockByIndex(index)?.dispatchChange()
        decorateListItems(holder)
      },
    })
    blockCaretNavigationRef.current = blockCaretNavigation

    // A picture inside a list item's text has no block of its own, so it takes
    // its width from a grip on the picture itself (`inlineImageResize`).
    const inlineImageResize = installInlineImageResize(holder)

    void instance.isReady.then(() => {
      // Initial render straight from the stored blocks when available; `value`
      // (markdown) is only parsed as a fallback for documents without blocks.
      const initialBlocks = initialBlocksRef.current
      lastRenderedValueRef.current = value
      lastRenderedBlocksRef.current = serializeBlocks(initialBlocks)
      suppressEmitRef.current = true
      void renderIntoEditor(instance, initialBlocks).then(() => {
        // Re-arm user edits: everything until now was programmatic.
        suppressEmitRef.current = false
        setEditorReady(true)
        // Undo/redo (editorjs-undo) must attach AFTER the editor is fully
        // initialized and the initial document is rendered: the plugin reads
        // editor.configuration (absent during the constructor) and its
        // baseline stack should start from the initial content. Keep the last
        // 10 changes so Ctrl/Cmd+Z and the Undo button walk back that far.
        const undo = new Undo({ editor: instance, maxLength: 10 })
        undoManagerRef.current = undo
        // Seed the baseline with the rendered document so the first undo goes
        // back to what the writer started from, not Editor.js's default block.
        void instance.save().then((saved) => {
          if (undoManagerRef.current !== undo) return
          undo.initialize({ blocks: saved.blocks ?? [] })
          undo.clear()
        }).catch(() => {
          // Without a baseline, later snapshots still record after changes.
        })
        // The `blocks` API exists from here on, so anything a drop queued while
        // this instance was initializing can finally be inserted.
        flushPendingBlockInserts(instance)
      })
    }).catch(() => {
      setEditorReady(true)
    })

    return () => {
      cancelPendingEmit()
      closeAllInlinePickers()
      referenceAutocomplete.destroy()
      slashMenu.destroy()
      blockCaretNavigation.destroy()
      blockCaretNavigationRef.current = null
      inlineImageResize.destroy()
      if (pendingEditTimer !== null) window.clearTimeout(pendingEditTimer)
      holder.removeEventListener('flow:editor-undo-snapshot', handleUndoSnapshot)
      holder.removeEventListener('beforeinput', handleBeforeInputForUndo, true)
      holder.removeEventListener('keydown', handleUndoShortcut, true)
      holder.removeEventListener('keydown', handleIndentKey, true)
      holder.removeEventListener('keydown', handleBlockStyleShortcut)
      holder.removeEventListener('keydown', handleMarkdownShortcut)
      holder.removeEventListener('keydown', handleStrikeShortcut)
      holder.removeEventListener('input', markEdited, true)
      editorRef.current = null
      undoManagerRef.current = null
      // The next mount creates a fresh instance whose holder is empty; keep the
      // render chain from carrying this instance's state across the remount.
      renderChainRef.current = Promise.resolve()
      lastRenderKeyRef.current = null
      lastRenderInstanceRef.current = null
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
      lastEmittedContentKeyRef.current = documentBlocksContentKey(blocks)
      lastGoodBlocksRef.current = blocks
      lastRenderedValueRef.current = value
      lastEmittedRef.current = value
      lastGoodMarkdownRef.current = value
      suppressEmitRef.current = true
      void renderIntoEditor(editorInstance, blocks).then(() => {
        suppressEmitRef.current = false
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
    void renderIntoEditor(editorInstance, markdownToBlocks(value)).then(() => {
      suppressEmitRef.current = false
    })
  }, [blocks, value, editorReady, cancelPendingEmit, renderIntoEditor])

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
    void renderIntoEditor(editorInstance, current).then(() => {
      suppressEmitRef.current = false
    }).catch(() => {
      suppressEmitRef.current = false
    })
  }, [inlineReferenceRenderKey, editorReady, renderIntoEditor])

  // A document switch whose content is identical to the previous document's is
  // dropped by the render identity check above, so its caret placement would
  // never run. Cover that case once the switch settles; the per-document guard
  // in the placement makes this a no-op everywhere else.
  useEffect(() => {
    if (!editorReady) return
    const timer = window.setTimeout(() => placeCaretForCurrentDocument(editorRef.current), 0)
    return () => window.clearTimeout(timer)
  }, [editorReady, documentPath, placeCaretForCurrentDocument])

  // Remember where the writer leaves the caret. Reopening the document in this
  // session (a pane remount, a switch away and back) restores it instead of
  // jumping to the top every time.
  useEffect(() => {
    if (!editorReady) return
    const holder = editorHolderRef.current
    if (holder === null) return
    const rememberCaret = () => {
      const caret = readCaretPosition(holder)
      if (caret !== null) {
        rememberCaretPosition(caretKeyForDocument(documentPathRef.current), caret)
      }
    }
    document.addEventListener('selectionchange', rememberCaret)
    holder.addEventListener('focusout', rememberCaret)
    return () => {
      rememberCaret()
      document.removeEventListener('selectionchange', rememberCaret)
      holder.removeEventListener('focusout', rememberCaret)
    }
  }, [editorReady])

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
    // TOC ids are slugs of the heading text (`hello-flow-world`), while the
    // rendered heading keeps its case and punctuation (`Hello, Flow World!`).
    // Comparing the two directly meant no heading ever matched and the click
    // did nothing — run both through the same slug helper instead.
    const headings = Array.from(dom.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'))
    const target = headings.find((heading) => headingIdFromText(heading.textContent ?? '') === slug)
    if (target !== undefined) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
    // Acknowledge the request even when the heading is gone (renamed/deleted):
    // a stale target would otherwise pin the editor's scroll state for the
    // next TOC click.
    completed?.()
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
    if (dateMatch && /^\d{4}-\d{2}-\d{2}$/.test(dateMatch)) {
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

  /** The block the slash menu asked a date for; null when the dialog came from
   *  elsewhere. Insertion targets it, so the chosen day lands where the writer
   *  typed `/`, not in whichever block holds focus after the dialog closes. */
  const datePickerTargetRef = useRef<HTMLElement | null>(null)
  // The caret saved when `/` was typed inside text, so an inline date lands
  // between the words instead of replacing the block.
  const datePickerRangeRef = useRef<Range | null>(null)
  // The dialog collects both halves before writing: choosing a day only
  // highlights it, and "Insert" commits the pair.
  const [datePickerDate, setDatePickerDate] = useState<Date | undefined>(undefined)
  const [datePickerTime, setDatePickerTime] = useState('')
  // Days that already carry an entry somewhere in the workspace, so the picker
  // shows the same dots the Calendar pane does. Loaded when the dialog opens.
  const [datePickerEntryDates, setDatePickerEntryDates] = useState<Date[]>([])
  // The visible month. Controlled so every opening starts on the month that
  // matters (today, or the nearest entry) instead of wherever the last visit
  // left the calendar.
  const [datePickerMonth, setDatePickerMonth] = useState<Date>(startOfMonth(new Date()))
  // Set the moment the writer picks a day or navigates: the entry list arrives
  // asynchronously and must not yank a month or day they already chose.
  const datePickerTouchedRef = useRef(false)

  useEffect(() => {
    if (!datePickerOpen) return
    let cancelled = false
    void loadCalendarDocuments()
      .then((documents) => {
        if (cancelled) return
        const dates = new Set<string>()
        for (const document of documents) {
          for (const date of datesWithEntries(document.body)) dates.add(date)
        }
        const entryDates = Array.from(dates).map((date) => {
          const [year, month, day] = date.split('-').map(Number)
          return new Date(year, month - 1, day)
        })
        setDatePickerEntryDates(entryDates)
        const today = new Date()
        // Nothing to see in this month: open where the entries are, so the dots
        // (and the day they sit on) are visible without paging.
        if (datePickerTouchedRef.current || entryDates.some((date) => sameMonth(date, today))) return
        const nearest = nearestEntryDate(entryDates, today)
        if (nearest === null) return
        setDatePickerMonth(startOfMonth(nearest))
        setDatePickerDate(nearest)
      })
      .catch(() => {
        // No dots without the list; picking a day still works.
        if (!cancelled) setDatePickerEntryDates([])
      })
    return () => { cancelled = true }
  }, [datePickerOpen])

  function handleDateRequest(target?: HTMLElement, range?: Range | null) {
    datePickerTargetRef.current = target ?? null
    datePickerRangeRef.current = target === undefined ? null : (range ?? null)
    const now = new Date()
    setDatePickerDate(now)
    setDatePickerTime(formatClock(now))
    setDatePickerMonth(startOfMonth(now))
    datePickerTouchedRef.current = false
    setDatePickerOpen(true)
  }

  function handleDatePickerSelect(date: Date | undefined) {
    datePickerTouchedRef.current = true
    setDatePickerDate(date)
  }

  function handleDatePickerMonthChange(month: Date) {
    datePickerTouchedRef.current = true
    setDatePickerMonth(month)
  }

  function handleDatePickerOpenChange(open: boolean) {
    if (open) {
      setDatePickerOpen(true)
      return
    }
    setDatePickerOpen(false)
    datePickerTargetRef.current = null
    datePickerRangeRef.current = null
  }

  function handleDateConfirm(): void {
    const target = datePickerTargetRef.current
    const range = datePickerRangeRef.current
    const date = datePickerDate
    setDatePickerOpen(false)
    datePickerTargetRef.current = null
    datePickerRangeRef.current = null
    if (date === undefined || target === null || !target.isConnected) return
    const time = datePickerTime.trim()
    writeDatedEntry(target, toISODateString(date), time === '' ? null : time, range)
  }

  // ---------------------------------------------------------------------------
  // Slash-menu block commands
  // ---------------------------------------------------------------------------

  /** Index of the block that contains `element`, in Editor.js block order. */
  function blockIndexForElement(element: HTMLElement): number {
    const holder = editorHolderRef.current
    const block = element.closest('.ce-block')
    if (holder === null || block === null) return -1
    return Array.from(holder.querySelectorAll<HTMLElement>('.ce-block')).indexOf(block as HTMLElement)
  }

  /**
   * Replace the empty block that held `/` with the chosen block. The target is
   * a paragraph or a list item's text (bullet, ordered, checklist, toggle), so
   * `/` works at any nesting depth. Editor.js has no generic "convert to any
   * tool" path (conversion needs per-tool configs), so the block is inserted at
   * the empty block's index and the empty block is removed from underneath it.
   *
   * A list command keeps the item's depth. Any other block picked inside a list
   * item becomes a child of that item: its `flowIndent` level is one more than
   * the item's depth, so an image sits under the item, one step right of the
   * item's text. The inserted block is then part of the list — Tab / Shift+Tab
   * indent it, a collapsed toggle hides it, and it ends no list run. An image
   * with no caret of its own is selected, so those keys work before the first
   * click.
   */
  /**
   * Put a freshly inserted block at a list item's nesting level.
   *
   * `blocks.insert` renders the new tool on its own queue, so the level cannot
   * be written while the insert call is still running: the `flowIndent` tune
   * wraps the content column afterwards and resets it to its own (flush) value,
   * which is why an image used to fall back to a line of its own. Wait for the
   * tune's stamp on the column, then write the level once. The tune saves the
   * level it reads off the column, so this is also what persists it.
   */
  function nestInsertedBlock(
    block: { holder: HTMLElement; dispatchChange: () => void } | undefined,
    depth: number,
  ): void {
    if (block === undefined || depth <= 0) return
    let attempts = 0
    const apply = (): void => {
      const content = block.holder.querySelector<HTMLElement>(':scope > .ce-block__content')
      // `data-flow-indent` exists once the tune has wrapped the column. Wait for
      // it, but never wait forever: a tool without the tune still gets nested.
      if (content === null || (content.dataset.flowIndent === undefined && attempts < 30)) {
        attempts += 1
        window.setTimeout(apply, 16)
        return
      }
      if (content === null) return
      applyBlockIndent(content, depth)
      block.dispatchChange()
      const holder = editorHolderRef.current
      if (holder !== null) decorateListItems(holder)
    }
    window.setTimeout(apply, 0)
  }

  function replaceEmptyBlockWith(
    target: HTMLElement,
    type: string,
    data: Record<string, unknown>,
  ): void {
    const tableCell = target.closest<HTMLElement>('.flow-table-cell')
    if (tableCell !== null && type === 'list-item') {
      insertTableCellSlashList(tableCell, typeof data.marker === 'string' ? data.marker : 'bullet')
      emitLiveEditor()
      return
    }
    const editorInstance = editorRef.current
    if (editorInstance === null) return
    const index = blockIndexForElement(target)
    if (index < 0) return
    const item = target.closest<HTMLElement>('.flow-list-item')
    const depth = item === null ? 0 : Math.max(0, Number(item.dataset.depth ?? 0) || 0)
    const insertData = item !== null && type === 'list-item'
      ? { ...data, depth }
      : data
    suppressEmitRef.current = true
    let inserted: { holder: HTMLElement; dispatchChange: () => void } | undefined
    try {
      inserted = editorInstance.blocks.insert(type, insertData as never, undefined, index, false)
      editorInstance.blocks.delete(index + 1)
    } finally {
      suppressEmitRef.current = false
    }
    if (item !== null && type !== 'list-item') {
      // One level deeper than the item the block was chosen in: the image
      // becomes a child of that item and sits under it, one step right of the
      // item's text, instead of taking the place of a list row.
      nestInsertedBlock(inserted, depth + 1)
    }
    // An image, divider or diagram has no caret: focus the block itself so Tab,
    // the arrows and Backspace act on it straight away.
    const editable = Array.from(
      inserted?.holder.querySelectorAll<HTMLElement>('[contenteditable="true"], textarea, input') ?? [],
    ).find((element) => element.getClientRects().length > 0)
    if (editable === undefined) {
      blockCaretNavigationRef.current?.focusBlock(index)
    } else {
      try {
        editorInstance.caret.setToBlock(index, 'start')
      } catch {
        // Blocks without an editable root (tables) have no caret target.
      }
    }
    emitLiveEditor()
  }

  const slashImageTargetRef = useRef<HTMLElement | null>(null)
  const slashImageInputRef = useRef<HTMLInputElement | null>(null)

  function requestSlashImage(target: HTMLElement): void {
    slashImageTargetRef.current = target
    slashImageInputRef.current?.click()
  }

  async function handleSlashImageChange(event: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = event.currentTarget
    const file = input.files?.[0]
    // Clearing lets the same file be chosen again on the next insert.
    input.value = ''
    const target = slashImageTargetRef.current
    slashImageTargetRef.current = null
    if (file === undefined || target === null || !target.isConnected) return
    try {
      const upload = createFlowImageUploader(getDocumentPath)
      const url = await upload({ file, onProgress: () => {} })
      // Inside a list item the picture stays in that item's own block, under
      // its text, so the item and its marker remain and no new block appears.
      const tableCell = target.closest<HTMLElement>('.flow-table-cell')
      if (tableCell !== null) {
        insertTableCellImage(tableCell, url, file.name)
        const holder = editorHolderRef.current
        const block = tableCell.closest<HTMLElement>('.ce-block')
        const index = holder === null || block === null
          ? -1
          : Array.from(holder.querySelectorAll<HTMLElement>('.ce-block')).indexOf(block)
        if (index >= 0) {
          editorRef.current?.blocks.getBlockByIndex(index)?.dispatchChange()
          emitLiveEditor()
        }
        return
      }
      const itemText = target.closest<HTMLElement>('.flow-list-item-text')
      if (itemText !== null) {
        const holder = editorHolderRef.current
        const block = itemText.closest<HTMLElement>('.ce-block')
        const index = holder === null || block === null
          ? -1
          : Array.from(holder.querySelectorAll<HTMLElement>('.ce-block')).indexOf(block)
        insertListItemImage(itemText, url, file.name)
        if (index >= 0) {
          editorRef.current?.blocks.getBlockByIndex(index)?.dispatchChange()
          emitLiveEditor()
        }
        return
      }
      replaceEmptyBlockWith(target, 'image', { file: { url }, caption: '' })
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[flow] slash image upload failed', { name: file.name, error })
    }
  }

  // ---------------------------------------------------------------------------
  // Imperative handle — the durability-critical API
  // ---------------------------------------------------------------------------

  /** Serialize the live editor, refresh the last-good refs, and notify the
   *  parent. Resolves with the fresh content so a flush path can persist
   *  exactly what it just read. */
  const snapshotEditor = useCallback(async (editorInstance: EditorJS): Promise<{ markdown: string; blocks: FlowBlock[] }> => {
    const editGeneration = editGenerationRef.current
    try {
      const saved = await editorInstance.save()
      lastSnapshotGenerationRef.current = editGeneration
      const savedBlocks = canonicalizeSavedBlocks(saved)
      const markdown = withTrailingNewline(blocksToMarkdown(savedBlocks))
      const contentKey = documentBlocksContentKey(savedBlocks)
      const contentChanged = contentKey !== lastEmittedContentKeyRef.current
      const metadataSaveRequested = metadataSaveRequestedRef.current
      metadataSaveRequestedRef.current = false
      lastGoodMarkdownRef.current = markdown
      lastGoodBlocksRef.current = savedBlocks
      lastEmittedRef.current = markdown
      lastEmittedBlocksRef.current = serializeBlocks(savedBlocks)
      if (contentChanged || metadataSaveRequested) {
        lastEmittedContentKeyRef.current = contentKey
        onChangeRef.current(markdown, savedBlocks)
      }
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
    hasPendingChanges: () =>
      editGenerationRef.current > lastSnapshotGenerationRef.current
      || emitTimerRef.current !== null
      || pendingBlockInsertsRef.current.length > 0
      || pendingEmitRef.current
      || metadataSaveRequestedRef.current,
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
      <Dialog open={datePickerOpen} onOpenChange={handleDatePickerOpenChange}>
        <DialogContent className="w-auto p-0 overflow-hidden">
          <DialogTitle className="sr-only">Pick a date and time</DialogTitle>
          <Calendar
            mode="single"
            selected={datePickerDate}
            onSelect={handleDatePickerSelect}
            month={datePickerMonth}
            onMonthChange={handleDatePickerMonthChange}
            modifiers={{ hasEntry: datePickerEntryDates }}
            modifiersClassNames={{ hasEntry: 'rdp-day-has-entry' }}
          />
          <div className="flex items-center gap-2 border-t border-border px-3 py-2.5">
            <label htmlFor="flow-date-picker-time" className="text-xs text-muted-foreground">Time</label>
            <Input
              id="flow-date-picker-time"
              type="time"
              value={datePickerTime}
              onChange={(event) => setDatePickerTime(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  handleDateConfirm()
                }
              }}
              aria-label="Time of day"
              className="h-8 w-28"
            />
            <div className="ml-auto flex items-center gap-1.5">
              <Button type="button" variant="ghost" size="sm" onClick={() => handleDatePickerOpenChange(false)}>
                Cancel
              </Button>
              <Button type="button" size="sm" disabled={datePickerDate === undefined} onClick={handleDateConfirm}>
                Insert
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <input
        ref={slashImageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => { void handleSlashImageChange(event) }}
      />
    </div>
  )
}))
