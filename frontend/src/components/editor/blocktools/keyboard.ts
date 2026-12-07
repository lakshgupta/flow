/**
 * Keyboard predicate helpers shared by the editor's key handlers.
 *
 * Tab needs one special case: on Linux/X11 Chromium reports Shift+Tab with
 * `key: "ISO_Left_Tab"` (and `code: "Tab"`). Editor.js matches it by keyCode,
 * so a handler that only looks for `"Tab"` lets Editor.js run its own Tab
 * navigation — the caret jumps to another block instead of indenting or
 * outdenting. Match the physical key as well as the common `key` value.
 */

type TabKeyEvent = Pick<KeyboardEvent, 'key'> & {
  code?: string
  keyCode?: number
}

/** True for Tab and Shift+Tab on every platform. */
export function isTabKey(event: TabKeyEvent): boolean {
  return event.key === 'Tab'
    || event.key === 'ISO_Left_Tab'
    || event.code === 'Tab'
    || event.keyCode === 9
}
