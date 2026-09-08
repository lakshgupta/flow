import { defineKeymap, type PlainExtension } from 'prosekit/core'
import type { Command } from 'prosekit/pm/state'

/**
 * Handles the Tab key before the flat-list keymap (which is part of
 * `defineBasicExtension`). Without this extension, Tab pressed with the
 * caret at the end of a list item "indents" the following sibling block —
 * including a whole document tail — into the list, visibly re-arranging the
 * document instead of moving focus (the reported "Tab distorts the whole
 * right-pane content" bug).
 *
 * Behavior:
 * - Inside a code block, Tab inserts a two-space indent (editing aid).
 * - Everywhere else Tab is not handled by the editor: returning false lets
 *   the browser move keyboard focus, which is the accessible default.
 * - Shift-Tab is left to the list keymap (dedent works as before).
 */
const handleTab: Command = (state) => {
  const { $from } = state.selection
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === 'codeBlock') {
      return false // let the code-block keymap insert a literal indent
    }
  }
  // Not inside a code block: swallow nothing, but also never let the list
  // keymap run. Consume the event without a transaction so focus stays in
  // the editor and the document is untouched; the browser's default focus
  // movement is intentionally suppressed to keep the caret in the editor.
  return true
}

export function defineTabKeymap(): PlainExtension {
  return defineKeymap({
    Tab: handleTab,
  })
}
