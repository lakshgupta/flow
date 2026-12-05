/**
 * Ink palette for the inline highlight / text-colour tools.
 *
 * A coloured run is stored as `<span style="color: var(--flow-ink-<tone>)">`
 * (see docs/architecture.md, "Inline formatting (selection toolbar)"): the
 * document keeps a *token*, not a hex value, so the same mark renders correctly
 * in both themes and in every read-only surface (preview, presentation, PDF).
 *
 * This module is the single source of the tone list, the `--flow-ink-*` naming
 * convention, and the per-theme values:
 *
 *   - the colour tool renders its swatches from `INK_TONES` + `inkColorValue`,
 *   - `styles/tokens.css` mirrors `inkTokenDeclarations` in `:root` / `.dark`,
 *   - the PDF export embeds the same declarations,
 *   - a unit test reads `styles/tokens.css` so the mirror cannot drift.
 *
 * The *codec* deliberately accepts any `--flow-ink-*` token rather than the
 * tones listed here (see `isInkColorValue`): renaming or retiring a tone must
 * not turn existing documents into literal text.
 */

/** Tones offered by the picker, in palette order. */
export const INK_TONES = ['red', 'amber', 'green', 'teal', 'violet', 'slate'] as const

export type InkTone = (typeof INK_TONES)[number]

export type InkTheme = 'light' | 'dark'

/**
 * Per-theme values. Light values are tuned for the warm off-white background,
 * dark ones for the near-black one; both stay above the contrast of the muted
 * text they replace.
 */
const INK_VALUES: Record<InkTone, Record<InkTheme, string>> = {
  red: { light: '#c0392b', dark: '#f87171' },
  amber: { light: '#a16207', dark: '#fbbf24' },
  green: { light: '#15803d', dark: '#4ade80' },
  teal: { light: '#0f766e', dark: '#2dd4bf' },
  violet: { light: '#6d28d9', dark: '#c4b5fd' },
  slate: { light: '#475569', dark: '#94a3b8' },
}

/** The CSS custom property holding a tone's ink colour (`--flow-ink-red`). */
export function inkVariable(tone: InkTone): string {
  return `--flow-ink-${tone}`
}

/**
 * The value stored in the document and read by every renderer. Using the
 * variable rather than the raw colour is what makes one mark work in both
 * themes.
 */
export function inkColorValue(tone: InkTone): string {
  return `var(${inkVariable(tone)})`
}

/** The exact `style` attribute value the colour tool writes. */
export function inkStyleDeclaration(tone: InkTone): string {
  return `color: ${inkColorValue(tone)}`
}

/** The resolved colour for a theme (consumed by the CSS and the print export). */
export function inkValue(tone: InkTone, theme: InkTheme): string {
  return INK_VALUES[tone][theme]
}

/** The custom property behind `<mark>`: highlight is a boolean mark, not a tone. */
export const HIGHLIGHT_VARIABLE = '--flow-highlight-bg'

/** Highlight background per theme — the browser default is unreadable on dark. */
const HIGHLIGHT_VALUES: Record<InkTheme, string> = {
  light: 'color-mix(in srgb, #f2c14e 55%, transparent)',
  dark: 'color-mix(in srgb, #f2c14e 28%, transparent)',
}

/** The highlight background for a theme. */
export function highlightValue(theme: InkTheme): string {
  return HIGHLIGHT_VALUES[theme]
}

/**
 * One theme's inline-mark declarations, as written into a stylesheet: every ink
 * tone plus the highlight background. `styles/tokens.css` mirrors this (asserted
 * by `editorInkPalette.test.ts`) and the PDF export embeds it verbatim.
 */
export function inkTokenDeclarations(theme: InkTheme): string {
  const tones = INK_TONES.map((tone) => `${inkVariable(tone)}: ${inkValue(tone, theme)};`)
  return [...tones, `${HIGHLIGHT_VARIABLE}: ${highlightValue(theme)};`].join(' ')
}

/** True for any `var(--flow-ink-*)` reference, whether or not it is a known tone. */
export function isInkColorValue(value: string): boolean {
  return /^var\(\s*--flow-ink-[a-z0-9-]+\s*\)$/.test(value.trim())
}

/**
 * The first `color` declaration of a `style` attribute, or null. Other
 * declarations are ignored — the codec drops them at the boundary, so a pasted
 * `<span style="color: …; font-weight: bold">` keeps its colour and nothing else.
 */
export function inkColorFromStyle(style: string | null | undefined): string | null {
  if (style === null || style === undefined || style === '') return null
  for (const declaration of style.split(';')) {
    const separator = declaration.indexOf(':')
    if (separator < 0) continue
    if (declaration.slice(0, separator).trim().toLowerCase() !== 'color') continue
    const value = declaration.slice(separator + 1).trim()
    return value === '' ? null : value
  }
  return null
}

/** True when the `style` attribute holds a flow ink colour (any token). */
export function isInkStyle(style: string | null | undefined): boolean {
  const color = inkColorFromStyle(style)
  return color !== null && isInkColorValue(color)
}

/**
 * The nearest ink span around `node`, stopping at the enclosing Editor.js block.
 *
 * The colour tool reads this to honour its "replace, never nest" rule: applying
 * a tone to text that is already coloured unwraps the span found here instead of
 * wrapping the selection in a second one.
 */
export function findInkSpan(node: Node | null): HTMLElement | null {
  let element = node === null ? null : node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  while (element !== null) {
    if (element.tagName === 'SPAN' && isInkStyle(element.getAttribute('style'))) {
      return element as HTMLElement
    }
    if (element.classList.contains('ce-block')) return null
    element = element.parentElement
  }
  return null
}

/** Replace an element with its own children (unwrap) and return them. */
export function unwrapElement(element: Element): Node[] {
  const children = Array.from(element.childNodes)
  element.replaceWith(...children)
  return children
}
