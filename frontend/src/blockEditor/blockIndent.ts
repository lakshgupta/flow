/**
 * Per-block indentation, shared by the block tune and the markdown codec.
 *
 * Lists nest through `depth`; every other block (table, image, diagram, code,
 * quote, paragraph, …) keeps its level in the `flowIndent` tune:
 * `tunes.flowIndent = { indent }`. Markdown cannot express that on the block
 * itself — indenting a table by four spaces turns it into a code block, and a
 * three-level indent would not survive at all — so both codecs carry the level
 * on the line before the block:
 *
 *     <!-- flow-indent: 2 -->
 *     | a | b |
 *
 * The comment renders as nothing and is consumed on parse, so an
 * export → import round trip keeps the indentation.
 */

export const MAX_BLOCK_INDENT = 6

/** Tune channel the level is stored in (see `BlockIndentTune`). */
export const BLOCK_INDENT_TUNE = 'flowIndent'

/**
 * One nesting step, in the same rhythm as a list item's own depth (`20px`).
 * The list's marker column (`1.2rem` slot + `0.45rem` gap) is added on top, so
 * a block nested under an item starts where that item's text starts.
 */
export const NESTING_INDENT_PX = 20

/** The list marker column: a fixed `1.2rem` slot and its `0.45rem` gap. */
export const NESTING_MARKER_REM = 1.65

const INDENT_MARKER = /^<!--\s*flow-indent:\s*(\d+)\s*-->$/

/** Clamp any stored value into a usable level (0 = flush with the column). */
export function normalizeBlockIndent(value: unknown): number {
  const level = Number(value)
  if (!Number.isFinite(level)) return 0
  return Math.min(Math.max(Math.trunc(level), 0), MAX_BLOCK_INDENT)
}

/** The level a stored block carries (0 when it has none or an unusable one). */
export function blockIndentLevel(block: { tunes?: Record<string, unknown> } | null | undefined): number {
  const tune = block?.tunes?.[BLOCK_INDENT_TUNE]
  const indent = tune !== null && typeof tune === 'object'
    ? (tune as { indent?: unknown }).indent
    : undefined
  return normalizeBlockIndent(indent)
}

/** The marker line that travels with a block in markdown. */
export function blockIndentMarker(level: number): string {
  return `<!-- flow-indent: ${normalizeBlockIndent(level)} -->`
}

/** The level a markdown line declares, or null when the line is not a marker. */
export function parseBlockIndentMarker(text: string | null | undefined): number | null {
  const match = INDENT_MARKER.exec((text ?? '').trim())
  if (match === null) return null
  return normalizeBlockIndent(match[1])
}

/** `block` carrying `level` in its indent tune (an untouched copy at 0). */
export function withBlockIndent<T extends { tunes?: Record<string, unknown> }>(block: T, level: number): T {
  const normalized = normalizeBlockIndent(level)
  if (normalized === 0) return block
  const tunes = { ...(block.tunes ?? {}) }
  const existing = tunes[BLOCK_INDENT_TUNE]
  const tune = existing !== null && typeof existing === 'object'
    ? (existing as Record<string, unknown>)
    : {}
  tunes[BLOCK_INDENT_TUNE] = { ...tune, indent: normalized }
  return { ...block, tunes }
}
