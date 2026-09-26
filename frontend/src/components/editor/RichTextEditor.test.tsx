import { act, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
const { FakeEditorJS, fakeEditorInstances } = vi.hoisted(() => {
  type FakeSavedBlock = { type: string; data: Record<string, unknown> }
  const fakeEditorInstances: InstanceType<typeof FakeEditorJSImpl>[] = []
  class FakeEditorJSImpl {
    onChange: (() => void) | null = null
    blocks: FakeSavedBlock[] = []
    destroyed = false
    // editorjs-undo reads editor.configuration.holder (real EditorJS API shape).
    configuration: { holder: unknown }

    constructor(config: { onChange?: () => void; placeholder?: string; holder?: unknown }) {
      this.onChange = config.onChange ?? null
      this.configuration = { holder: config.holder ?? {} }
      fakeEditorInstances.push(this as unknown as InstanceType<typeof FakeEditorJSImpl>)
    }

    isReady = Promise.resolve()

    async render(output: { blocks: FakeSavedBlock[] }): Promise<void> {
      this.blocks = output.blocks
      // Editor.js render() does not invoke onChange; matches real behavior so
      // pushes don't self-trigger emits.
    }

    async save(): Promise<{ blocks: FakeSavedBlock[] }> {
      return { blocks: this.blocks.map((b) => ({ ...b, data: { ...b.data } })) }
    }

    destroy(): Promise<void> {
      this.destroyed = true
      return Promise.resolve()
    }

    /** Test helper: simulate a user edit by replacing blocks and firing onChange. */
    simulateUserEdit(blocks: FakeSavedBlock[]): void {
      this.blocks = blocks
      this.onChange?.()
    }
  }
  return { FakeEditorJS: FakeEditorJSImpl, fakeEditorInstances }
})

type FakeSavedBlock = { type: string; data: Record<string, unknown> }

vi.mock('@editorjs/editorjs', () => ({
  default: FakeEditorJS,
}))

// The real tool classes are unused under the mock (the fake ignores config),
// but importing them would drag in Editor.js internals; mock them to no-ops.
vi.mock('@editorjs/header', () => ({ default: class {} }))
vi.mock('@editorjs/nested-list', () => ({ default: class {} }))
vi.mock('@editorjs/checklist', () => ({ default: class {} }))
vi.mock('@editorjs/quote', () => ({ default: class {} }))
vi.mock('@editorjs/code', () => ({ default: class {} }))
vi.mock('@editorjs/table', () => ({ default: class {} }))
vi.mock('@editorjs/image', () => ({ default: class {} }))
vi.mock('@editorjs/delimiter', () => ({ default: class {} }))
// editorjs-undo attaches MutationObservers to real Editor.js DOM structures
// that only exist when the real editor has rendered; stub it here (its own
// behavior is third-party tested).
vi.mock('editorjs-undo', () => ({
  default: class UndoStub {
    constructor(_options: { editor: unknown }) {}
  },
}))

function renderEditor(props: Partial<Parameters<typeof RichTextEditor>[0]> = {}) {
  const onChange = vi.fn()
  const ref = { current: null as RichTextEditorHandle | null }
  const view = render(
    <RichTextEditor
      ref={ref}
      value={props.value ?? ''}
      onChange={props.onChange ?? onChange}
      placeholder={props.placeholder}
      ariaLabel={props.ariaLabel}
      documentPath={props.documentPath}
      searchQuery={props.searchQuery}
      searchIndex={props.searchIndex}
    />,
  )
  return { onChange: props.onChange ?? onChange, ref, view }
}

beforeEach(() => {
  fakeEditorInstances.length = 0
  vi.useFakeTimers()
})

afterEach(() => {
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
    expect(fakeEditorInstances[0].blocks).toEqual([
      { type: 'header', data: { text: 'Title', level: 1 } },
      { type: 'nested-list', data: { style: 'unordered', items: [
        { content: 'a', items: [], ordered: false },
        { content: 'b', items: [], ordered: false },
      ] } },
    ])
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
    expect(fakeEditorInstances[0].blocks).toEqual(blocks)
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
    expect(instance.blocks).toEqual([{ type: 'paragraph', data: { text: 'edited' } }])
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
    expect(instance.blocks).toEqual([{ type: 'paragraph', data: { text: 'edited' } }])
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
    expect(instance.blocks).toEqual([{ type: 'paragraph', data: { text: 'second doc' } }])
    // No self-emit: an external push does not trigger onChange.
    expect(onChange).not.toHaveBeenCalled()
  })

  it('shows the placeholder only while the document is empty', async () => {
    const { view } = renderEditor({ value: '', placeholder: 'Type here…' })
    await makeReady()
    expect(view.container.querySelector('.flow-editor-placeholder')?.textContent).toBe('Type here…')

    const instance = fakeEditorInstances[0]
    instance.simulateUserEdit([{ type: 'paragraph', data: { text: 'now populated' } }])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DOC_CHANGE_EMIT_DELAY_MS + 10)
    })
    expect(view.container.querySelector('.flow-editor-placeholder')).toBeNull()
  })

  it('exposes DOC_CHANGE_EMIT_DELAY_MS for callers that await the emit window', () => {
    expect(DOC_CHANGE_EMIT_DELAY_MS).toBe(100)
  })
})
