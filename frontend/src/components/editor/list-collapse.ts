import type { Node as ProseNode } from "prosekit/pm/model";
import { Plugin, PluginKey, TextSelection, type Command, type EditorState, type Transaction } from "prosekit/pm/state";
import { Decoration, DecorationSet, type EditorView } from "prosekit/pm/view";
import { definePlugin, type PlainExtension } from "prosekit/core";

/**
 * Collapse support for bullet, ordered, and task lists.
 *
 * Prosekit's flat-list schema gives every `list` node a `collapsed` attribute
 * and renders `data-list-collapsable` / `data-list-collapsed` DOM attributes
 * for every kind, but its marker click handling and the child-hiding CSS are
 * hardcoded to `kind: "toggle"`. This extension adds the missing pieces for
 * the other kinds:
 *
 * - A disclosure chevron widget rendered in the gutter of every collapsible,
 *   non-toggle list node (toggle lists already collapse via their marker).
 * - A click handler that flips the node's `collapsed` attribute — the same
 *   mutation prosekit's own `toggleCollapsed` command performs.
 *
 * The chevron is deliberately a separate widget rather than a restyled marker:
 * prosekit's marker mousedown handler is kind-specific and consuming (task
 * checkboxes toggle the check, toggle markers toggle collapse), so a separate
 * element avoids fighting those handlers and gives every kind one consistent
 * affordance.
 */

const pluginKey = new PluginKey<DecorationSet>("flow-list-collapse");

/** True when the list node can collapse: it has item content beyond its own text. */
export function isCollapsibleListNode(node: ProseNode): boolean {
  if (node.type.name !== "list") {
    return false;
  }
  // Toggle-kind lists collapse via their own marker; never add a chevron.
  if (node.attrs.kind === "toggle") {
    return false;
  }
  // Mirrors prosekit's defaultIsToggleable: a list is collapsible when it
  // holds the item text plus at least one child block, and the first child is
  // not a nested list (nested-list-first continuations are not items).
  return node.childCount >= 2 && !isListNode(node.firstChild);
}

function isListNode(node: ProseNode | null | undefined): boolean {
  return node !== null && node !== undefined && node.type.name === "list";
}

/**
 * Pure decision for the collapse click: returns the transaction to apply, or
 * null when the click should not collapse anything.
 */
export function collapseClickTransaction(state: EditorState, listPos: number): Transaction | null {
  const list = state.doc.nodeAt(listPos);
  if (list === null || !isCollapsibleListNode(list)) {
    return null;
  }
  const tr = state.tr;
  const collapsing = !list.attrs.collapsed;
  tr.setNodeAttribute(listPos, "collapsed", collapsing);

  // Keep the caret out of now-hidden content: if the selection sits inside the
  // list being collapsed, move it onto the item's own text.
  if (collapsing) {
    const listEnd = listPos + list.nodeSize;
    const { from, to } = state.selection;
    if (from >= listPos && to <= listEnd) {
      // End of the first child's inline content = end of the item's own text:
      // enter the list (+1), enter the item's block node (+1), then skip its
      // inline content.
      const itemText = list.child(0);
      const textEnd = listPos + 2 + itemText.content.size;
      // Resolve against tr.doc: setNodeAttribute already replaced the doc,
      // and prosemirror validates the selection against the transaction's
      // current document. Positions are unchanged by attribute-only steps.
      tr.setSelection(TextSelection.create(tr.doc, textEnd));
    }
  }
  return tr;
}

function createChevronWidget(collapsed: boolean, listPos: number): HTMLElement {
  const span = document.createElement("span");
  span.className = "flow-list-collapse-toggle";
  span.setAttribute("contenteditable", "false");
  span.setAttribute("aria-expanded", collapsed ? "false" : "true");
  span.setAttribute("aria-label", collapsed ? "Expand list item" : "Collapse list item");
  span.setAttribute("role", "button");
  // The widget lives inside the list's first text block, so DOM-based
  // resolution (closest) would also work — but the stamped doc position is
  // cheaper and unambiguous; decorations are rebuilt on every document
  // change, so the stamp never goes stale.
  span.dataset.listPos = String(listPos);
  return span;
}

function createListCollapsePlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: pluginKey,
    state: {
      init(_, state): DecorationSet {
        return buildDecorations(state.doc);
      },
      apply(tr, old): DecorationSet {
        // Attribute-only changes (collapse toggles) must re-render chevrons;
        // mapping alone would keep stale aria-expanded state.
        if (tr.docChanged || tr.steps.length > 0) {
          return buildDecorations(tr.doc);
        }
        return old;
      },
    },
    props: {
      decorations(state): DecorationSet | undefined {
        return pluginKey.getState(state);
      },
      handleDOMEvents: {
        mousedown(view, event): boolean {
          // Prevent the caret from jumping when the chevron is pressed.
          const target = event.target;
          if (target instanceof Element && target.closest(".flow-list-collapse-toggle")) {
            event.preventDefault();
            return true;
          }
          return false;
        },
        click(view, event): boolean {
          const target = event.target;
          if (!(target instanceof Element) || !target.closest(".flow-list-collapse-toggle")) {
            return false;
          }
          const chevron = target.closest(".flow-list-collapse-toggle");
          if (!(chevron instanceof HTMLElement) || chevron.dataset.listPos === undefined) {
            return false;
          }
          const listPos = Number.parseInt(chevron.dataset.listPos, 10);
          if (!Number.isFinite(listPos) || view.state.doc.nodeAt(listPos) === null) {
            return false;
          }
          const tr = collapseClickTransaction(view.state, listPos);
          if (tr !== null) {
            view.dispatch(tr);
            return true;
          }
          return false;
        },
      },
    },
  });
}

function buildDecorations(doc: ProseNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!isCollapsibleListNode(node)) {
      return;
    }
    const collapsed = node.attrs.collapsed === true;
    // Place the chevron inside the item's first text block (before its inline
    // content) so it renders on the same line as the item text — left of the
    // text, like the readonly view's toggle. A widget placed before the list
    // node itself would be a block sibling and render on its own line above
    // the list. Fall back to a pre-list widget when the first child is not a
    // text block (no inline content to attach to).
    const firstChild = node.child(0);
    const widgetPos = firstChild.isTextblock ? pos + 2 : pos;
    decorations.push(
      Decoration.widget(widgetPos, () => createChevronWidget(collapsed, pos), {
        side: -1,
        // Collapse state is part of the widget identity so the decoration is
        // rebuilt (and aria-expanded updated) when the attribute flips.
        key: `list-collapse-${collapsed ? "closed" : "open"}`,
        ignoreSelection: true,
      }),
    );
  });
  return DecorationSet.create(doc, decorations);
}

/**
 * Flip the collapsed attribute of the list node at `listPos`. Exported for
 * tests; the click handler uses the same transaction builder.
 */
export const toggleListCollapse: Command = (state, dispatch) => {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth >= 0; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name === "list") {
      const listPos = $from.before(depth);
      const tr = collapseClickTransaction(state, listPos);
      if (tr === null) {
        return false;
      }
      if (dispatch !== undefined) {
        dispatch(tr);
      }
      return true;
    }
  }
  return false;
};

export function defineListCollapse(): PlainExtension {
  return definePlugin(() => createListCollapsePlugin());
}
