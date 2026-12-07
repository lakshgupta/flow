/**
 * Minimal Editor.js code tool that preserves the fence language.
 *
 * The official @editorjs/code tool stores only `{ code }`, which would drop
 * `mermaid` / `excalidraw` / language annotations on every save and break
 * the markdown codec's round-trip guarantee. This tool stores `{ code, lang }`.
 *
 * The editor is a plain `<textarea>` with a Prism-highlighted `<pre>` layered
 * behind it: the textarea keeps native editing (caret, selection, IME), while
 * the visible coloured text comes from the highlight layer. Both layers share
 * one font metric and wrapping rule so the caret lines up with the glyphs.
 *
 * `enableLineBreaks` is required: without it Editor.js treats Enter inside the
 * block as "split the block", so the textarea could never hold more than the
 * first line. Declaring line breaks lets Enter insert a newline instead.
 *
 * Tab is contextual: with the caret in the textarea it indents the code (or
 * every selected line) and Shift+Tab outdents it; anywhere else in the block
 * the editor's block-indent handler moves the whole block.
 */

import type { API, BlockTool, BlockToolData, ToolConfig } from '@editorjs/editorjs'

import {
  CODE_LANGUAGES,
  codeLanguageLabel,
  highlightCode,
  isKnownCodeLanguage,
  normalizeCodeLanguage,
} from './codeHighlight'
import { isTabKey } from './keyboard'

export interface CodeWithLangData extends BlockToolData {
  code: string
  lang: string
}

/** One indent level inside the code textarea. Two spaces keep the stored
 *  markdown fence stable across editors that do not expand tabs. */
export const CODE_INDENT = '  '

/** The first column of the line containing `index`. */
function lineStartAt(value: string, index: number): number {
  return value.lastIndexOf('\n', index - 1) + 1
}

/**
 * The span of whole lines a Tab applies to. A selection that ends exactly at a
 * line start does not include that next line, matching every code editor.
 */
function selectedLineRange(value: string, start: number, end: number): { from: number; to: number } {
  const from = lineStartAt(value, start)
  const coveredEnd = end > start && value[end - 1] === '\n' ? end - 1 : end
  const newline = value.indexOf('\n', coveredEnd)
  return { from, to: newline === -1 ? value.length : newline }
}

/** Every line start in the selection, in ascending order. */
function lineStartsIn(value: string, from: number, to: number): number[] {
  const starts: number[] = []
  for (let index = from; index <= to; index += 1) {
    if (index === from || value[index - 1] === '\n') starts.push(index)
  }
  return starts
}

/**
 * Indent the caret's line, or every line the selection touches.
 *
 * Returns the new text and selection so the caller (and its tests) can reason
 * about the edit without a live textarea.
 */
export function indentCodeText(
  value: string,
  start: number,
  end: number,
): { value: string; start: number; end: number } {
  const { from, to } = selectedLineRange(value, start, end)
  const starts = lineStartsIn(value, from, to)
  let next = value
  for (let index = starts.length - 1; index >= 0; index -= 1) {
    next = next.slice(0, starts[index]) + CODE_INDENT + next.slice(starts[index])
  }
  const collapsed = start === end
  const shiftBefore = (index: number): number =>
    starts.filter((at) => (collapsed ? at <= index : at < index)).length * CODE_INDENT.length
  return {
    value: next,
    start: start + shiftBefore(start),
    end: end + shiftBefore(end),
  }
}

/**
 * Outdent the caret's line, or every line the selection touches, removing one
 * tab or up to two leading spaces per line. The caret never moves left of the
 * line start when part of its own indentation is removed.
 */
export function outdentCodeText(
  value: string,
  start: number,
  end: number,
): { value: string; start: number; end: number } {
  const { from, to } = selectedLineRange(value, start, end)
  const removals: Array<{ at: number; length: number }> = []
  let line = from
  while (line <= to) {
    const newline = value.indexOf('\n', line)
    const lineText = value.slice(line, newline === -1 ? value.length : newline)
    const length = lineText.startsWith('\t')
      ? 1
      : (lineText.match(/^ {1,2}/)?.[0].length ?? 0)
    if (length > 0) removals.push({ at: line, length })
    if (newline === -1 || newline >= to) break
    line = newline + 1
  }
  let next = value
  for (let index = removals.length - 1; index >= 0; index -= 1) {
    const { at, length } = removals[index]
    next = next.slice(0, at) + next.slice(at + length)
  }
  const shiftBefore = (index: number): number =>
    removals
      .filter(({ at }) => at < index)
      .reduce((total, { at, length }) => total + Math.min(length, index - at), 0)
  return {
    value: next,
    start: start - shiftBefore(start),
    end: end - shiftBefore(end),
  }
}
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText !== undefined) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Permission denied or no secure context: fall through to the fallback.
  }
  const scratch = document.createElement('textarea')
  scratch.value = text
  scratch.setAttribute('readonly', '')
  scratch.style.position = 'fixed'
  scratch.style.opacity = '0'
  document.body.appendChild(scratch)
  scratch.select()
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    scratch.remove()
  }
}

export class CodeWithLang implements BlockTool {
  private api: API
  private data: CodeWithLangData
  private readOnly: boolean

  static get toolbox() {
    return {
      title: 'Code',
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',
    }
  }

  static get isReadOnlySupported() {
    return true
  }

  /** Let the textarea keep Enter (see the class comment). */
  static get enableLineBreaks() {
    return true
  }

  // Lets the block-style shortcuts (and "Convert to") carry text into a code
  // block and back without losing it.
  static get conversionConfig() {
    return { export: 'code', import: 'code' }
  }

  static get sanitize() {
    return {
      code: true,
    }
  }

  constructor({ data, api, readOnly }: { data?: Partial<CodeWithLangData>; api: API; readOnly?: boolean; config?: ToolConfig }) {
    this.api = api
    this.readOnly = readOnly === true
    this.data = { code: data?.code ?? '', lang: data?.lang ?? '' }
  }

  render(_readOnly?: boolean): HTMLElement {
    const holder = document.createElement('div')
    holder.classList.add('flow-code-block')

    const code = this.data.code
    const language = normalizeCodeLanguage(this.data.lang)

    // ── Language picker ───────────────────────────────────────────────────
    const bar = document.createElement('div')
    bar.className = 'flow-code-block-bar'
    const langLabel = document.createElement('label')
    langLabel.className = 'flow-code-block-lang-label'
    langLabel.textContent = 'Language'
    const select = document.createElement('select')
    select.className = 'flow-code-block-lang'
    select.setAttribute('aria-label', 'Code language')
    select.disabled = this.readOnly
    const known = isKnownCodeLanguage(this.data.lang)
    if (!known) {
      // Preserve a fence language the picker does not offer (haskell, nix, …)
      // rather than silently rewriting it to plain text.
      const custom = document.createElement('option')
      custom.value = this.data.lang
      custom.textContent = codeLanguageLabel(this.data.lang)
      select.appendChild(custom)
    }
    for (const option of CODE_LANGUAGES) {
      const element = document.createElement('option')
      element.value = option.id
      element.textContent = option.label
      select.appendChild(element)
    }
    select.value = known ? language : this.data.lang
    langLabel.appendChild(select)
    bar.appendChild(langLabel)

    const copyButton = document.createElement('button')
    copyButton.type = 'button'
    copyButton.className = 'flow-code-block-copy'
    copyButton.textContent = 'Copy'
    copyButton.title = 'Copy code'
    copyButton.setAttribute('aria-label', 'Copy code')
    let copyResetTimer: number | undefined
    copyButton.addEventListener('click', (event) => {
      // A button inside a block must not move focus or start a block selection.
      event.preventDefault()
      event.stopPropagation()
      void copyText(textarea.value).then((copied) => {
        if (!copied) return
        copyButton.textContent = 'Copied'
        copyButton.dataset['state'] = 'copied'
        if (copyResetTimer !== undefined) window.clearTimeout(copyResetTimer)
        copyResetTimer = window.setTimeout(() => {
          copyButton.textContent = 'Copy'
          delete copyButton.dataset['state']
        }, 1400)
      })
    })
    bar.appendChild(copyButton)
    holder.appendChild(bar)

    // ── Line-number gutter, highlight layer and textarea ──────────────────
    const editor = document.createElement('div')
    editor.className = 'flow-code-editor'

    const gutter = document.createElement('pre')
    gutter.className = 'flow-code-gutter'
    gutter.setAttribute('aria-hidden', 'true')

    const codePane = document.createElement('div')
    codePane.className = 'flow-code-code'

    const highlight = document.createElement('pre')
    highlight.className = 'flow-code-highlight'
    highlight.setAttribute('aria-hidden', 'true')
    const highlightCodeElement = document.createElement('code')
    highlight.appendChild(highlightCodeElement)

    const textarea = document.createElement('textarea')
    textarea.value = code
    textarea.placeholder = 'Code…'
    textarea.rows = Math.max(3, code.split('\n').length)
    textarea.readOnly = this.readOnly
    textarea.spellcheck = false
    textarea.setAttribute('autocapitalize', 'off')
    textarea.setAttribute('autocomplete', 'off')
    // No soft wrap: the highlight layer and textarea then share one line grid
    // exactly, so the caret can never drift from the coloured text. Long lines
    // scroll horizontally like a code editor.
    textarea.classList.add('flow-code-input')
    textarea.setAttribute('wrap', 'off')
    textarea.setAttribute('aria-label', 'Code')

    const refresh = (): void => {
      const current = normalizeCodeLanguage(this.data.lang)
      highlightCodeElement.className = `language-${current}`
      highlightCodeElement.innerHTML = highlightCode(this.data.code, this.data.lang)
    }
    /** Keep the gutter row-for-row with the source and grow the textarea. */
    const syncLines = (): void => {
      const lineCount = Math.max(1, textarea.value.split('\n').length)
      gutter.textContent = Array.from({ length: lineCount }, (_, index) => String(index + 1)).join('\n')
      textarea.rows = Math.max(3, lineCount)
    }
    const syncScroll = (): void => {
      highlight.scrollTop = textarea.scrollTop
      highlight.scrollLeft = textarea.scrollLeft
      gutter.scrollTop = textarea.scrollTop
    }

    textarea.addEventListener('input', () => {
      this.data.code = textarea.value
      syncLines()
      refresh()
      syncScroll()
    })
    textarea.addEventListener('scroll', syncScroll)
    // While the caret is in the code textarea, Tab belongs to the code: indent
    // the caret's line (or the selected lines) instead of offsetting the block.
    // The editor's block-indent handler runs in the capture phase on the holder,
    // so it excludes this textarea by class; stopping the bubble here keeps
    // Editor.js's own block navigation from moving the caret to another block.
    textarea.addEventListener('keydown', (event) => {
      if (this.readOnly || !isTabKey(event) || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const start = textarea.selectionStart
      const end = textarea.selectionEnd
      const result = event.shiftKey
        ? outdentCodeText(textarea.value, start, end)
        : indentCodeText(textarea.value, start, end)
      if (result.value === textarea.value) return
      textarea.value = result.value
      textarea.setSelectionRange(result.start, result.end)
      // A normal input event updates the tool's data, the highlight layer and
      // the gutter, and lets Editor.js schedule the save.
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    select.addEventListener('change', () => {
      // Plain text is stored as an empty fence language, like the codec writes it.
      this.data.lang = select.value === 'text' ? '' : select.value
      refresh()
      // Tell Editor.js the block changed; its change listener is bound to the
      // tool's input events, and `save()` reads `this.data`.
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })

    refresh()
    syncLines()
    codePane.append(highlight, textarea)
    editor.append(gutter, codePane)
    holder.appendChild(editor)
    return holder
  }

  save(): CodeWithLangData {
    // this.data is kept current by the textarea's input handler.
    return { code: this.data.code, lang: this.data.lang }
  }
}
