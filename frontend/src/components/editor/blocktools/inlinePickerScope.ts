/**
 * Tracks open inline-tool popovers so the editor shell can close them when the
 * editor is destroyed.
 *
 * Editor.js has no teardown hook for inline tools: each toolbar open builds a
 * fresh tool instance, and a picker still open at destroy time would keep its
 * document/window listeners for the rest of the page's life.
 */

const openPickers = new Set<() => void>()

/** Register a close callback while a picker is open; returns its unregister. */
export function trackInlinePicker(close: () => void): () => void {
  openPickers.add(close)
  return () => {
    openPickers.delete(close)
  }
}

/** Close every open inline picker. Called when an editor instance is destroyed. */
export function closeAllInlinePickers(): void {
  for (const close of Array.from(openPickers)) close()
}
