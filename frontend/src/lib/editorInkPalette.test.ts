import { describe, expect, it } from 'vitest'

// The token layer is read from disk because it is the one consumer of the palette
// tokens that cannot import this module, and the two are compared below.
// (Colour tokens live in src/styles/tokens.css, not in src/styles.css.)
// (@types/node is deliberately not part of the `src` project's type
// environment, hence the suppressed import.)
// @ts-expect-error -- vitest resolves node builtins at runtime
import { readFileSync } from 'node:fs'

import {
  HIGHLIGHT_VARIABLE,
  INK_TONES,
  findInkSpan,
  highlightValue,
  inkColorFromStyle,
  inkColorValue,
  inkStyleDeclaration,
  inkTokenDeclarations,
  inkValue,
  inkVariable,
  isInkColorValue,
  isInkStyle,
  unwrapElement,
} from './editorInkPalette'

// Resolved against the frontend package directory, which is where `npm test`
// runs (vitest rewrites `import.meta.url` into a dev-server URL).
const styles: string = readFileSync('src/styles/tokens.css', 'utf8')

/**
 * The body of the first rule whose selector is exactly `selector` — matched at
 * the start of a line, so a selector mentioned in a comment does not count.
 */
function declarationBlock(selector: string): string {
  const start = styles.indexOf(`\n${selector} {`)
  expect(start, `${selector} block is missing from tokens.css`).toBeGreaterThanOrEqual(0)
  return styles.slice(start, styles.indexOf('}', start))
}

describe('ink palette tokens', () => {
  it('names the variables the tools store', () => {
    expect(inkVariable('red')).toBe('--flow-ink-red')
    expect(inkColorValue('red')).toBe('var(--flow-ink-red)')
    expect(inkStyleDeclaration('teal')).toBe('color: var(--flow-ink-teal)')
  })

  it('declares a value for every tone in both themes', () => {
    for (const tone of INK_TONES) {
      expect(inkValue(tone, 'light'), tone).toMatch(/^#[0-9a-f]{6}$/)
      expect(inkValue(tone, 'dark'), tone).toMatch(/^#[0-9a-f]{6}$/)
      expect(inkValue(tone, 'light'), tone).not.toBe(inkValue(tone, 'dark'))
    }
  })

  it('renders the declaration block the stylesheet and the PDF export mirror', () => {
    expect(inkTokenDeclarations('light')).toBe(
      '--flow-ink-red: #c0392b; --flow-ink-amber: #a16207; --flow-ink-green: #15803d; ' +
        '--flow-ink-teal: #0f766e; --flow-ink-violet: #6d28d9; --flow-ink-slate: #475569; ' +
        '--flow-highlight-bg: color-mix(in srgb, #f2c14e 55%, transparent);',
    )
  })

  // The stylesheet is the only consumer that cannot import this module, so the
  // two must be compared by a test or they drift silently.
  it('mirrors every declaration in styles.css', () => {
    const light = declarationBlock(':root')
    const dark = declarationBlock('.dark')
    for (const tone of INK_TONES) {
      expect(light, `:root ${tone}`).toContain(`${inkVariable(tone)}: ${inkValue(tone, 'light')};`)
      expect(dark, `.dark ${tone}`).toContain(`${inkVariable(tone)}: ${inkValue(tone, 'dark')};`)
    }
    expect(light).toContain(`${HIGHLIGHT_VARIABLE}: ${highlightValue('light')};`)
    expect(dark).toContain(`${HIGHLIGHT_VARIABLE}: ${highlightValue('dark')};`)
  })
})

describe('ink colour values', () => {
  it('recognises any flow ink token, not just the current tones', () => {
    expect(isInkColorValue('var(--flow-ink-red)')).toBe(true)
    expect(isInkColorValue('var( --flow-ink-red )')).toBe(true)
    // Retiring a tone must not turn existing documents into literal text.
    expect(isInkColorValue('var(--flow-ink-crimson)')).toBe(true)
    expect(isInkColorValue('red')).toBe(false)
    expect(isInkColorValue('var(--primary)')).toBe(false)
    expect(isInkColorValue('var(--flow-ink-red); color: blue')).toBe(false)
  })

  it('reads the first colour declaration of a style attribute', () => {
    expect(inkColorFromStyle('color: var(--flow-ink-red)')).toBe('var(--flow-ink-red)')
    expect(inkColorFromStyle('color: var(--flow-ink-red); font-weight: bold')).toBe('var(--flow-ink-red)')
    expect(inkColorFromStyle('font-weight: bold; color: red')).toBe('red')
    expect(inkColorFromStyle('color:')).toBeNull()
    expect(inkColorFromStyle('background-color: red')).toBeNull()
    expect(inkColorFromStyle('')).toBeNull()
    expect(inkColorFromStyle(null)).toBeNull()
    expect(inkColorFromStyle(undefined)).toBeNull()
  })

  it('tells an ink style from any other style', () => {
    expect(isInkStyle('color: var(--flow-ink-green)')).toBe(true)
    expect(isInkStyle('color: var(--flow-ink-crimson)')).toBe(true)
    expect(isInkStyle('color: red')).toBe(false)
    expect(isInkStyle('font-weight: bold')).toBe(false)
  })
})

describe('ink DOM helpers', () => {
  function buildEditor(html: string): HTMLElement {
    document.body.innerHTML = `<div class="ce-block"><div class="ce-block__content"><div id="ed">${html}</div></div></div>`
    return document.getElementById('ed') as HTMLElement
  }

  it('finds the colour span around a node, through nested markup', () => {
    const editor = buildEditor('<span style="color: var(--flow-ink-red)"><b>hot</b></span>')
    const text = editor.querySelector('b')?.firstChild as Text
    const span = findInkSpan(text)
    expect(span?.tagName).toBe('SPAN')
    expect(span?.getAttribute('style')).toBe('color: var(--flow-ink-red)')
  })

  it('ignores a span that paints no ink colour', () => {
    const editor = buildEditor('<span class="note" style="color: red">hot</span>')
    expect(findInkSpan(editor.querySelector('.note')?.firstChild as Text)).toBeNull()
  })

  it('stops at the enclosing block so another block is never unwrapped', () => {
    document.body.innerHTML =
      '<div class="ce-block"><div id="ed">plain</div></div>' +
      '<div class="ce-block"><div id="other"><span style="color: var(--flow-ink-red)">hot</span></div></div>'
    const text = document.querySelector('#ed')?.firstChild as Text
    expect(findInkSpan(text)).toBeNull()
  })

  it('unwraps an element in place, keeping its children', () => {
    const editor = buildEditor('<span style="color: var(--flow-ink-red)">hot</span>')
    const span = editor.querySelector('span') as HTMLElement
    unwrapElement(span)
    expect(editor.querySelector('span')).toBeNull()
    expect(editor.innerHTML).toBe('hot')
  })
})
