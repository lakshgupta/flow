---
id: design/20260911-001-FEAT-list-collapse-all-kinds/design
type: note
graph: design/20260911-001-FEAT-list-collapse-all-kinds
title: Collapse support for bullet, ordered, and task lists — design note
description: 'Design proposal — status: Approved (persistence folded into scope)'
tags:
    - design
---

Approved design (2026-09-11; persistence folded into scope same day). Make any list item with children collapsible — bullet, ordered, and task lists, not just toggle lists — by reusing prosekit's existing collapsed attribute and child-hiding machinery, and adding the missing pieces: a disclosure chevron widget, collapse CSS for the other kinds, and a Markdown round-trip representation so collapsed state survives reload.

Summary
- Collapse currently only exists for kind:"toggle" lists. Prosekit's list schema gives every list node a collapsed attribute and renders data-list-collapsable / data-list-collapsed DOM attributes for every kind, but the marker click behavior, child-hiding CSS, and disclosure icon are hardcoded to toggle. Additionally, editorHTMLToMarkdown (Turndown) drops all list data-* attributes, so collapse state did not survive reload.
- Scope: (a) collapse UI for bullet/ordered/task via chevron widget; (b) CSS to hide children of collapsed lists of any kind; (c) Markdown persistence of collapsed state.

Goals
- Clicking the chevron of any list item with children (bullet, ordered, task) collapses or expands its children; toggle lists keep their existing marker-driven collapse.
- Children hidden while collapsed; the item's own text stays visible; uncollapsing restores children.
- Task-list checkbox behavior unchanged.
- No schema change.
- Collapsed state persists across save/reload through the Markdown source of truth, for all list kinds (including toggle).

Non-Goals
- A keyboard shortcut for collapse/expand.
- Collapsing multiple selected items at once.
- Changing the readonly RenderedMarkdown view.
- Persisting other list attributes (kind/order) beyond what already round-trips today.

User Experience
- Bullet list: item with children shows a disclosure chevron in the gutter. Click collapses; children disappear; chevron flips closed.
- Ordered list: number retained; chevron in the gutter; content gutter widens slightly on collapsible items.
- Task list: checkbox stays; chevron next to it. Checkbox toggles the check; chevron collapses.
- Toggle lists: unchanged (marker is the disclosure triangle; no chevron).
- Save/reload: a collapsed item is still collapsed after closing and reopening the document; expanded items stay expanded. Collapsed state is stored in the Markdown file itself.

Architecture
Frontend-only; no changes to internal/core, schema, or transport.

1. New extension frontend/src/components/editor/list-collapse.ts, unioned into defineEditorExtension:
   - Plugin with widget decorations: on doc changes, scan for collapsible list nodes (type name 'list', kind !== 'toggle', childCount >= 2, first child not a nested list) and render a chevron widget span.flow-list-collapse-toggle (contenteditable=false, aria-expanded) at each such node's start.
   - Why a widget: prosekit's marker mousedown handler is kind-specific and consuming (task checkbox toggles the check; toggle toggles collapse); a separate chevron avoids fighting those handlers.
   - Click flow: mousedown preventDefault; click resolves the ancestor .prosemirror-flat-list via view.posAtDOM and dispatches tr.setNodeAttribute(pos, 'collapsed', !collapsed), with a safe-selection fixup moving a caret stranded inside now-hidden children onto the item text.
   - Toggle-kind lists excluded (marker already collapses).

2. CSS in frontend/src/styles.css:
   - .flow-list-collapse-toggle chevron styling (open/closed glyph via aria-expanded, muted color, pointer cursor, hover emphasis).
   - Broadened hiding rule: .prosemirror-flat-list[data-list-collapsable][data-list-collapsed] > .list-content > :nth-child(n+2) { display: none; } for all kinds.

3. Markdown persistence (new scope) in frontend/src/richText.ts:
   - Representation: an HTML comment marker token, <!-- collapsed -->, placed immediately after the item marker text on the item's first line, e.g. '- <!-- collapsed --> Parent'. Rationale: it is valid CommonMark inside list items, survives every Markdown processor as an inert comment, is invisible in rendered views, cannot collide with user text (comments cannot be typed as literal text in this editor without HTML escaping), and degrades to 'expanded' in any other tool that opens the file.
   - Export: Turndown rule matching the list item root element carrying data-list-collapsed (getDocHTML emits li.prosemirror-flat-list with data-* attrs; verified) and prefixing the token to the item's serialized content. The rule must fire before/instead of the default list-item handling for that item and compose with the existing listItemParagraph and task-checkbox rules. Items without the attribute emit no token; nested collapsed lists each emit their own token on their own item line.
   - Import: post-process the HTML produced by markdownToHTML before it feeds the editor: locate li elements whose first paragraph starts with an HTML comment node whose text is 'collapsed', remove the comment, and set data-list-collapsed on the li. Prosekit's existing parseDOM rules then read data-list-collapsed into attrs.collapsed (verified against createParseDomRules). This is a DOM pass over the rendered HTML, keeping markdown-it configuration untouched.
   - Round-trip stability: import removes the token and encodes it as an attribute; export re-emits the token from the attribute only — repeated save/load cycles must not accumulate tokens or blank lines (same discipline as normalizeMarkdownListSpacing).

Data And Interfaces
- No schema/API changes. Collapsed state lives in list node attrs in the editor and as the <!-- collapsed --> token on the item line in Markdown files (the source of truth).
- New module list-collapse.ts exporting defineListCollapse(): PlainExtension and isCollapsibleListNode(node).
- New CSS class .flow-list-collapse-toggle with aria-expanded.
- richText.ts gains one Turndown rule (export) and one DOM post-processing pass (import).

Control Flow
1. Editing: doc changes -> plugin recomputes chevron decorations.
2. Click: preventDefault on mousedown -> click flips collapsed via setNodeAttribute (+ selection fixup) -> DOM re-renders.
3. CSS hides/shows children.
4. Save: onChange -> getMarkdown() (getDocHTML -> editorHTMLToMarkdown) -> Turndown emits the comment token for collapsed items -> persisted Markdown.
5. Load: Markdown -> markdownToHTML -> import DOM pass converts comment tokens to data-list-collapsed -> editor parses collapsed attrs -> chevrons show closed state.

Edge Cases And Failure Modes
- Toggle lists: no chevron; collapse via marker; persistence token applies to them as well.
- Task lists: checkbox clicks never collapse; the token is orthogonal to the checked state representation.
- Childless items: not collapsible, no chevron, never emit the token.
- Item whose first child is a nested list: excluded from chevrons (mirrors prosekit's defaultIsToggleable).
- Caret inside a child when collapsing: moved to the item text.
- Undo: collapse/expand is a normal attribute transaction.
- Deep nesting: each level collapses independently; tokens are per item line.
- Hand-edited files: a malformed or unexpected comment position is ignored (import only accepts the token as the first node of the item's first paragraph); worst case the item renders expanded.
- Round-trip drift: export must be idempotent (no token accumulation); covered by tests. If the comment-inside-li import proves fragile under markdown-it's html handling in practice, fallback: encode the token as a literal text marker handled by a markdown-it inline rule, decided during implementation with round-trip tests as the arbiter.

Testing Strategy
- list-collapse.test.tsx (real editor): chevron rendering per kind; click collapse/expand; task checkbox isolation; toggle exclusion; caret fixup.
- Round-trip tests in richText tests: bullet/ordered/task/toggle docs with nested children and collapsed parents -> editorHTMLToMarkdown emits exactly one token per collapsed item on the item line -> markdownToHTML + DOM pass + editor parse restores collapsed attrs -> second export round yields byte-identical Markdown (idempotence); expanded items and hand-edited malformed tokens behave as specified.
- Visual verification of chevron + hiding in the built app.

Risks And Tradeoffs
- Widget decorations vs. CSS-only: avoids marker handler conflicts; slightly heavier. Worth it.
- Gutter shift ~1em on collapsible items only. Acceptable.
- Import complexity: markdown-it's raw-HTML comment handling inside list items is the riskiest piece; round-trip tests are the gate, with the documented fallback.
- Non-Flow tools editing the file may drop the comments (most Markdown processors preserve comments, but not all); worst case is items render expanded — no data loss.
- prosekit may ship first-class non-toggle collapse later; extension is small and removable.

Open Questions
1. Resolved: persistence is in scope with the comment-token representation.
2. Slash-menu entry for collapsible lists: leaning no; the chevron is the affordance.
3. Default state for newly-indented children: expanded (assumed) vs inherit parent state.

Approval: user approved in chat on 2026-09-11; persistence scope addition requested and approved the same day. Design note recorded under design/20260911-001-FEAT-list-collapse-all-kinds/design.