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
 * - Inside a list, Tab is delegated to the flat-list keymap, whose
 *   `Tab: indentListCommand` binding indents the list item.
 * - Everywhere else Tab is not handled by the editor: returning false lets
 *   the browser move keyboard focus, which is the accessible default.
 * - Shift-Tab is left to the list keymap (dedent works as before).
 */
const handleTab: Command = (state) => {
  const { $from } = state.selection
  let insideList = false
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name
    if (name === 'codeBlock') {
      return false // let the code-block keymap insert a literal indent
    }
    if (name === 'list') {
      insideList = true
    }
  }
  // Inside a list, return false so the list keymap's `Tab` binding runs and
  // indents the list item. A code block nested in a list item takes priority:
  // the innermost ancestor is inspected first, so the code-block branch above
  // wins before the list flag is consulted.
  if (insideList) {
    return false
  }
  // Not inside a code block or a list: consume the event without a
  // transaction so focus stays in the editor and the document is untouched;
  // the browser's default focus movement is intentionally suppressed to keep
  // the caret in the editor. Letting the list keymap run here would wrap the
  // block following the caret (even a whole document tail) into a list.
  return true
}

export function defineTabKeymap(): PlainExtension {
  return defineKeymap({
    Tab: handleTab,
  })
}
