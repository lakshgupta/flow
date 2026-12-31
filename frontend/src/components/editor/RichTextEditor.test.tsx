import { act, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetWailsBindings, stubWailsBindings } from '@/test/wailsRuntime'
import { DOC_CHANGE_EMIT_DELAY_MS, RichTextEditor, type RichTextEditorHandle } from './RichTextEditor'

vi.mock('@/components/ui/calendar', () => ({ Calendar: () => null }))
vi.mock('react-day-picker', () => ({ DayPicker: () => null }))
vi.mock('react-day-picker/style.css', () => ({}))
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => children,
  DialogContent: ({ children }: { children: ReactNode }) => children,
  DialogTitle: ({ children }: { children: ReactNode }) => children,
}))

/**
 * Editor.js is ESM-only and depends on real layout/selection APIs that jsdom
 * lacks. Following the repo's established pattern of mocking heavy editor
 * internals, we mock the EditorJS class with a deterministic fake that
 * exercises the shell's real logic: onChange → debounced emit →
 * blocksToMarkdown, echo skipping, external push rendering, and the durability
 * handle.
 *
 * vi.hoisted keeps the fake available to the hoisted vi.mock factory.
 */
const { FakeEditorJS, fakeEditorInstances, fakeEditorBehavior } = vi.hoisted(() => {
  type FakeSavedBlock = { type: string; data: Record<string, unknown> }
  const fakeEditorInstances: InstanceType<typeof FakeEditorJSImpl>[] = []
  /** Test switch: while true the fake withholds its `blocks` API and holds
   *  `isReady` open until the test calls `start()`. A real Editor.js instance
   *  looks exactly like that between construction and initialization, which is
   *  the window a remounting host opens. */
  const fakeEditorBehavior = { deferStart: false }
  class FakeEditorJSImpl {
    onChange: (() => void) | null = null
    /** The editor's content: what save() serializes. */
    savedBlocks: FakeSavedBlock[] = []
    /** The blocks API. Editor.js attaches it only once initialization finishes,
     *  so a freshly constructed instance has none — mirrors the real thing. */
    blocks: { insert: (type: string, data: Record<string, unknown>) => void } | undefined
    destroyed = false
    // editorjs-undo reads editor.configuration.holder (real EditorJS API shape).
    configuration: { holder: unknown }
    private exposeBlocks: (() => void) | null = null
    /** Caret API calls: the shell places the caret when a document opens. */
    caretCalls: Array<{ blockIndex: number; position: string; offset: number }> = []
    caret = {
      setToBlock: (blockIndex: number, position: string, offset: number): boolean => {
        this.caretCalls.push({ blockIndex, position, offset })
        return true
      },
      setToFirstBlock: (position: string): boolean => {
        this.caretCalls.push({ blockIndex: 0, position, offset: 0 })
        return true
      },
    }

    constructor(config: { onChange?: () => void; holder?: unknown }) {
      this.onChange = config.onChange ?? null
      this.configuration = { holder: config.holder ?? {} }
      fakeEditorInstances.push(this as unknown as InstanceType<typeof FakeEditorJSImpl>)

      const blocksApi = {
        // The real API inserts through the BlockManager; recording the saved
        // shape is enough here, since the shell only reads it back via save().
        insert: (type: string, data: Record<string, unknown>): void => {
          this.savedBlocks.push({ type, data })
        },
      }
      if (fakeEditorBehavior.deferStart) {
        this.isReady = new Promise<void>((resolve) => {
          this.exposeBlocks = () => {
            this.blocks = blocksApi
            resolve()
          }
        })
      } else {
        this.blocks = blocksApi
        this.isReady = Promise.resolve()
      }
    }

    isReady: Promise<void>

    /** Test helper: finish initialization of a deferred fake. */
    start(): void {
      const expose = this.exposeBlocks
      this.exposeBlocks = null
      expose?.()
    }

    async render(output: { blocks: FakeSavedBlock[] }): Promise<void> {
      this.savedBlocks = output.blocks
      // Editor.js render() does not invoke onChange; matches real behavior so
      // pushes don't self-trigger emits. A minimal DOM is rendered so DOM
      // passes (TOC navigation, highlighting) have real heading elements.
      const holder = this.configuration.holder as HTMLElement | undefined
      if (holder !== undefined) {
        holder.innerHTML = output.blocks
          .map((block) => {
            const data = block.data as { text?: unknown; level?: unknown }
            const text = typeof data.text === 'string' ? data.text.replace(/<[^>]*>/g, '') : ''
            if (block.type === 'header') {
              const level = typeof data.level === 'number' ? data.level : 2
              return `<div class="ce-block"><h${level}>${text}</h${level}></div>`
            }
            return `<div class="ce-block"><div>${text}</div></div>`
          })
          .join('')
      }
    }

    async save(): Promise<{ blocks: FakeSavedBlock[] }> {
      return { blocks: this.savedBlocks.map((b) => ({ ...b, data: { ...b.data } })) }
    }

    destroy(): Promise<void> {
      this.destroyed = true
      return Promise.resolve()
    }

    /** Test helper: simulate a user edit by replacing blocks and firing onChange. */
    simulateUserEdit(blocks: FakeSavedBlock[]): void {
      this.savedBlocks = blocks
      this.onChange?.()
    }
  }
  return { FakeEditorJS: FakeEditorJSImpl, fakeEditorInstances, fakeEditorBehavior }
})

type FakeSavedBlock = { type: string; data: Record<string, unknown> }

vi.mock('@editorjs/editorjs', () => ({
  default: FakeEditorJS,
}))

// The real tool classes are unused under the mock (the fake ignores config),
// but importing them would drag in Editor.js internals; mock them to no-ops.
vi.mock('@editorjs/header', () => ({ default: class {} }))
vi.mock('@editorjs/quote', () => ({ default: class {} }))
vi.mock('@editorjs/table', () => ({ default: class {} }))
vi.mock('@editorjs/image', () => ({ default: class {} }))
vi.mock('@editorjs/delimiter', () => ({ default: class {} }))
// editorjs-undo attaches MutationObservers to real Editor.js DOM structures
// that only exist when the real editor has rendered; stub it here (its own
// behavior is third-party tested).
vi.mock('editorjs-undo', () => ({
  default: class UndoStub {
    constructor(_options: { editor: unknown }) {}
    initialize(_data: unknown) {}
    clear() {}
    registerChange() {}
  },
}))

/**
 * Simulate the Linux desktop drop: WebKitGTK hands dropped files over as a
 * `text/uri-list` and leaves `dataTransfer.files` empty.
 */
function dropFileURI(container: HTMLElement, uriList: string): void {
  // The drop listener is registered on the editor wrapper (capture phase), the
  // same host the real drag lands on.
  const wrapper = container.querySelector('.codex-editor-wrapper')
  if (wrapper === null) {
    throw new Error('editor wrapper not found')
  }

  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: {
      getData: (type: string) => (type === 'text/uri-list' ? uriList : ''),
      types: ['text/uri-list'],
      files: [],
    },
  })
  // The drop handler reports through React state (the diagnostic banner).
  act(() => {
    wrapper.dispatchEvent(event)
  })
}

/** Install the Wails binding the URI-drop path uploads through. */
function stubWailsURIUpload(upload: (uri: string, documentPath: string) => Promise<string>): void {
  stubWailsBindings({ UploadFileFromLocalPath: upload })
}

function renderEditor(props: Partial<Parameters<typeof RichTextEditor>[0]> = {}) {
  const onChange = vi.fn()
  const ref = { current: null as RichTextEditorHandle | null }
  const view = render(
    <RichTextEditor
      ref={ref}
      value={props.value ?? ''}
      onChange={props.onChange ?? onChange}
      ariaLabel={props.ariaLabel}
      documentPath={props.documentPath}
      searchQuery={props.searchQuery}
      searchIndex={props.searchIndex}
    />,
  )
  return { onChange: props.onChange ?? onChange, ref, view }
}

describe('caret on open', () => {
  it('scrolls to the heading a table-of-contents item names', async () => {
    const scrollSpy = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => undefined)
    const onScrollCompleted = vi.fn()
    try {
      const { rerender } = render(
        <RichTextEditor value={'# Getting Started\n\n## Next Steps'} onChange={vi.fn()} onScrollCompleted={onScrollCompleted} />,
      )
      await makeReady()

      rerender(
        <RichTextEditor
          value={'# Getting Started\n\n## Next Steps'}
          onChange={vi.fn()}
          onScrollCompleted={onScrollCompleted}
          scrollToHeadingSlug="getting-started"
        />,
      )

      // The TOC id is a lowercase slug; the heading is `Getting Started`.
      expect(scrollSpy).toHaveBeenCalledTimes(1)
      const scrolled = scrollSpy.mock.instances[0] as unknown as HTMLElement
      expect(scrolled.tagName).toBe('H1')
      expect(scrolled.textContent).toBe('Getting Started')
      expect(onScrollCompleted).toHaveBeenCalledTimes(1)
    } finally {
      scrollSpy.mockRestore()
    }
  })

  it('opens an empty page at the start of its first block instead of a hint', async () => {
    // jsdom has no layout, and the shell only takes focus on a visible surface.
    const rects = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue({ length: 1 } as unknown as DOMRectList)
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    try {
      const { view } = renderEditor({ value: '' })
      await makeReady()

      // The old empty-document hint is gone; the blinking caret is the cue.
      expect(view.queryByText('Start writing…')).toBeNull()
      const caretCalls = fakeEditorInstances[0]?.caretCalls ?? []
      expect(caretCalls[caretCalls.length - 1]).toEqual({ blockIndex: 0, position: 'default', offset: 0 })
    } finally {
      rects.mockRestore()
    }
  })
})

beforeEach(() => {
  fakeEditorInstances.length = 0
  fakeEditorBehavior.deferStart = false
  vi.useFakeTimers()
})

afterEach(() => {
  resetWailsBindings()
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
})

async function makeReady() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('RichTextEditor (Editor.js shell)', () => {
  it('renders the initial markdown into blocks', async () => {
    renderEditor({ value: '# Title\n\n- a\n- b' })
    await makeReady()
    expect(fakeEditorInstances).toHaveLength(1)
    expect(fakeEditorInstances[0].savedBlocks).toEqual([
      { type: 'header', data: { text: 'Title', level: 1 } },
      { type: 'list-item', data: { marker: 'bullet', depth: 0, content: 'a' } },
      { type: 'list-item', data: { marker: 'bullet', depth: 0, content: 'b' } },
    ])
  })

  it('does not mint block metadata just by rendering a pin-enabled document', async () => {
    const onChange = vi.fn()
    render(
      <RichTextEditor ref={{ current: null }} pinDocumentId="doc-1" value="# Title" onChange={onChange} />,
    )
    await makeReady()
    expect(fakeEditorInstances[0].savedBlocks).toEqual([
      { type: 'header', data: { text: 'Title', level: 1 } },
    ])
    expect(onChange).not.toHaveBeenCalled()
  })

  it('mounts from stored block JSON without parsing markdown', async () => {
    // A rawMarkdown block proves the editor never went through markdown: this
    // content round-trips as a header when parsed from markdown, but arrives
    // verbatim here.
    const blocks = [{ type: 'rawMarkdown', data: { source: '# Not a header' } }]
    const onChange = vi.fn()
    render(
      <RichTextEditor ref={{ current: null }} value="# Not a header" blocks={blocks} onChange={onChange} />,
    )
    await makeReady()
    expect(fakeEditorInstances[0].savedBlocks).toEqual(blocks)
    // Mounting is programmatic: no self-emit.
    expect(onChange).not.toHaveBeenCalled()
  })

  it('emits debounced onChange markdown after a user edit', async () => {
    const { onChange } = renderEditor({ value: '# Doc' })
    await makeReady()
    const instance = fakeEditorInstances[0]

    instance.simulateUserEdit([{ type: 'header', data: { text: 'Changed', level: 1 } }])
    expect(onChange).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DOC_CHANGE_EMIT_DELAY_MS + 10)
    })
    expect(onChange).toHaveBeenCalledWith('# Changed\n', [{ type: 'header', data: { text: 'Changed', level: 1 } }])
  })

  it('refreshes the snapshot refs on a change, before the debounced emit', async () => {
    const { ref } = renderEditor({ value: 'first' })
    await makeReady()
    const instance = fakeEditorInstances[0]

    // User edits; the debounced emit has not fired yet (fake timers).
    instance.simulateUserEdit([{ type: 'paragraph', data: { text: 'second' } }])
    await makeReady()

    // Durability contract: a change refreshes the snapshot the synchronous
    // getters return, so a flush path that reads them persists the newest
    // content instead of the previous one.
    expect(ref.current?.getBlocks()).toEqual([{ type: 'paragraph', data: { text: 'second' } }])
    expect(ref.current?.getMarkdown()).toBe('second\n')
  })

  it('flush() awaits the live serialization and returns the newest content', async () => {
    const { onChange, ref } = renderEditor({ value: 'first' })
    await makeReady()
    const instance = fakeEditorInstances[0]

    // Type, then flush in the same turn — the shape of "type, then immediately
    // open another document", where the previous snapshot must not win.
    instance.simulateUserEdit([{ type: 'paragraph', data: { text: 'second' } }])
    const handle = ref.current
    if (handle?.flush === undefined) {
      throw new Error('expected the editor handle to expose flush()')
    }
    const flushed = await act(async () => await handle.flush!())

    expect(flushed).toEqual({
      markdown: 'second\n',
      blocks: [{ type: 'paragraph', data: { text: 'second' } }],
    })
    expect(ref.current?.getMarkdown()).toBe('second\n')
    expect(onChange).toHaveBeenCalledWith('second\n', [{ type: 'paragraph', data: { text: 'second' } }])
  })

  it('getMarkdown() re-emits the fresh content to the parent', async () => {
    const { onChange, ref } = renderEditor({ value: 'first' })
    await makeReady()
    const instance = fakeEditorInstances[0]

    instance.simulateUserEdit([{ type: 'paragraph', data: { text: 'second' } }])
    ref.current?.getMarkdown()
    await makeReady()

    expect(onChange).toHaveBeenCalledWith('second\n', [{ type: 'paragraph', data: { text: 'second' } }])
  })

  it('skips autosave echoes (parent hands back the same markdown)', async () => {
    const props = { value: 'same' }
    const onChange = vi.fn()
    const ref = { current: null as RichTextEditorHandle | null }
    const { rerender } = render(
      <RichTextEditor ref={ref} value={props.value} onChange={onChange} />,
    )
    await makeReady()
    const instance = fakeEditorInstances[0]

    instance.simulateUserEdit([{ type: 'paragraph', data: { text: 'edited' } }])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DOC_CHANGE_EMIT_DELAY_MS + 10)
    })
    expect(onChange).toHaveBeenCalledWith('edited\n', [{ type: 'paragraph', data: { text: 'edited' } }])

    // Echo: parent re-renders with the same markdown — blocks must not be
    // replaced (that would reset caret/formatting state).
    props.value = 'edited'
    rerender(<RichTextEditor ref={ref} value={props.value} onChange={onChange} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(instance.savedBlocks).toEqual([{ type: 'paragraph', data: { text: 'edited' } }])
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('skips autosave echoes on the block-JSON channel too', async () => {
    const initialBlocks = [{ type: 'paragraph', data: { text: 'same' } }]
    const props: { blocks: Array<{ type: string; data: Record<string, unknown> }> } = { blocks: initialBlocks }
    const onChange = vi.fn()
    const { rerender } = render(
      <RichTextEditor ref={{ current: null }} value="same" blocks={props.blocks} onChange={onChange} />,
    )
    await makeReady()
    const instance = fakeEditorInstances[0]

    instance.simulateUserEdit([{ type: 'paragraph', data: { text: 'edited' } }])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DOC_CHANGE_EMIT_DELAY_MS + 10)
    })
    expect(onChange).toHaveBeenCalledWith('edited\n', [{ type: 'paragraph', data: { text: 'edited' } }])

    // Echo: parent re-renders with the blocks it was handed — the editor must
    // not re-render (that would reset caret/formatting).
    props.blocks = [{ type: 'paragraph', data: { text: 'edited' } }]
    rerender(<RichTextEditor ref={{ current: null }} value="edited" blocks={props.blocks} onChange={onChange} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(instance.savedBlocks).toEqual([{ type: 'paragraph', data: { text: 'edited' } }])
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('pushes a genuinely new external value into the editor', async () => {
    const props = { value: 'first doc' }
    const onChange = vi.fn()
    const ref = { current: null as RichTextEditorHandle | null }
    const { rerender } = render(
      <RichTextEditor ref={ref} value={props.value} onChange={onChange} />,
    )
    await makeReady()
    const instance = fakeEditorInstances[0]

    props.value = 'second doc'
    rerender(<RichTextEditor ref={ref} value={props.value} onChange={onChange} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(instance.savedBlocks).toEqual([{ type: 'paragraph', data: { text: 'second doc' } }])
    // No self-emit: an external push does not trigger onChange.
    expect(onChange).not.toHaveBeenCalled()
  })

  it('inserts a Wails URI drop as an image block and emits it', async () => {
    stubWailsURIUpload((uri, documentPath) => {
      expect(uri).toBe('file:///tmp/dropped.png')
      expect(documentPath).toBe('data/content/execution/gallery.md')
      return Promise.resolve('/api/files?path=dropped.png')
    })
    const { onChange, view } = renderEditor({
      value: 'Gallery body',
      documentPath: 'data/content/execution/gallery.md',
    })
    await makeReady()

    dropFileURI(view.container, 'file:///tmp/dropped.png')
    await makeReady()

    expect(fakeEditorInstances[0].savedBlocks).toEqual([
      { type: 'paragraph', data: { text: 'Gallery body' } },
      { type: 'image', data: { file: { url: '/api/files?path=dropped.png' } } },
    ])
    expect(onChange).toHaveBeenCalledWith(
      'Gallery body\n\n![image](/api/files?path=dropped.png)\n',
      [
        { type: 'paragraph', data: { text: 'Gallery body' } },
        { type: 'image', data: { file: { url: '/api/files?path=dropped.png' } } },
      ],
    )
  })

  it('keeps a Wails URI drop that arrives before the editor is initialized', async () => {
    // A remounting host (a document pane switching between the center and the
    // rail, say) constructs a new Editor.js instance, and the instance exposes
    // no blocks API until it finishes initializing. A drop landing in that
    // window must still produce its image block: it used to be silently lost.
    fakeEditorBehavior.deferStart = true
    stubWailsURIUpload(() => Promise.resolve('/api/files?path=dropped.png'))
    const { onChange, view } = renderEditor({ value: 'Gallery body' })

    const instance = fakeEditorInstances[0]
    expect(instance.blocks).toBeUndefined()

    dropFileURI(view.container, 'file:///tmp/dropped.png')
    await makeReady()

    // Nothing can be inserted yet — but nothing may be dropped either.
    expect(instance.savedBlocks).toEqual([])
    expect(onChange).not.toHaveBeenCalled()

    // Initialization finishes: the queued block and its emit are applied.
    await act(async () => {
      instance.start()
    })
    await makeReady()

    expect(instance.savedBlocks).toEqual([
      { type: 'paragraph', data: { text: 'Gallery body' } },
      { type: 'image', data: { file: { url: '/api/files?path=dropped.png' } } },
    ])
    expect(onChange).toHaveBeenCalledWith(
      'Gallery body\n\n![image](/api/files?path=dropped.png)\n',
      [
        { type: 'paragraph', data: { text: 'Gallery body' } },
        { type: 'image', data: { file: { url: '/api/files?path=dropped.png' } } },
      ],
    )
  })

  it('exposes DOC_CHANGE_EMIT_DELAY_MS for callers that await the emit window', () => {
    expect(DOC_CHANGE_EMIT_DELAY_MS).toBe(100)
  })
})
