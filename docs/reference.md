# Reference

This document keeps the detailed workspace, storage, and development reference material that does not need to live in the top-level README.

## Design Documentation

- UI design and styling guidance is documented in [docs/DESIGN.md](DESIGN.md).
- Use [docs/DESIGN.md](DESIGN.md) as the canonical reference when designing or updating UI.

## Workspace Layout

- `.flow/flow.db` — canonical workspace store: every document, revision, attachment, canvas position, viewport, graph color, and workspace setting, plus the GUI port/panel widths/appearance, command timeout, and `integrations.jira` (`host`, `projects`). Configure it with `flow configure` or the settings UI; there is no `flow.yaml` (a legacy one is imported once on first open and archived under `.flow/config/backups/`). Tracker credentials are read from `.flow/config/credentials` or environment variables only.
- `.flow/config/flow.index` — derived SQLite cache for search, graph trees, edges, and edge validation. Rebuilt from `flow.db`; never edit it and never treat its contents as canonical.
- `.flow/data/` — Markdown interchange tree. `flow import` reads it by default, and `flow export --out <dir>` writes that same layout wherever it is pointed. The normal read/write path never touches it.
- `.flow/data/content/<graph>/` — stored and exported document paths; canonical graph roots are `design/` and `development/`.
- `external/jira/<PROJECT>/` — read-only mirrored Jira tickets created by `flow sync --service jira`; never edited by hand, deleted-in-source issues get an `archived-source` tag instead of removal.
- `.flow/config/credentials` — per-workspace tracker tokens and emails. Never commit it.
- `.flow/config/backups/` — transient pre-upgrade rollback snapshots in `<from-version>-<ts>/{flow.db,snapshot.json,markdown/}`, written only while an upgrade or schema migration is pending and removed once the new binary opens the store successfully; a failed migration keeps the snapshot. An archived legacy `flow.yaml` also lands here.
- `.flow/config/gui-server.json` / `.flow/config/desktop-app.json` — runtime state for the running browser service and desktop app. `.flow/logs/` holds per-workspace logs with 15-day rotation.
- `.flow/tmp/taskfiles/` — transient `taskfile-*.yml` renderings of a command document's Taskfile, written so `go-task` has a real entrypoint to run and deleted again when the run finishes. A sweep reclaims any file whose writing process died mid-run (pid checked, with a one-hour age fallback) when a workspace is initialized or a new Taskfile is written. Nothing else is stored here, and it is safe to delete at any time.

`flow init` creates this baseline workspace structure; entries marked *on demand* appear the first time the feature that owns them runs:

```text
.flow/
  .gitignore
  flow.db             # canonical store (the only committable content)
  config/
    flow.index        # derived cache, git-ignored
    gui-server.json   # runtime state, git-ignored (written on demand)
    desktop-app.json  # runtime state, git-ignored (written on demand)
    credentials       # git-ignored (written on demand)
    backups/          # git-ignored (transient, written on demand)
  data/
    content/          # empty until `flow export` writes documents
  logs/               # git-ignored, on demand: `flow service` / `flow desktop`
  tmp/                # git-ignored, on demand: transient Taskfiles written while a command runs
```

Only `flow.db` and `.gitignore` are meant to be committed; every other entry above is derived, transient, or per-machine, and `flow init` records all of them in `.flow/.gitignore`.

Layout rules:

- Home is a document stored in `flow.db` under the `data/home.md` path. It is not part of the graph tree, and `flow init` seeds it in the store without writing a file.
- Graph documents are stored with `data/content/<graph>/<file>.md` paths; that same layout is what `flow export` writes and `flow import` reads.
- Record keeping should use only two top-level graph directories: `design/` and `development/`.
- Sub-graph naming is mandatory: `YYYYMMDD-NNN-<type>-<title>`.
- Design records live under `design/YYYYMMDD-NNN-<type>-<title>/...`.
- Planning and implementation records live under `development/YYYYMMDD-NNN-<type>-<title>/...`.
- `NNN` is the zero-padded incremental count of directories created on that `YYYYMMDD` date.
- The stored document `type` determines whether a document is a note, a task, or a command.
- The stored document path is authoritative for graph membership; the `graph` value is normalized to the path.
- `flow init` seeds the Home document and applies default GUI panel width ratios when no configuration has been written yet; defaults stay in effect until `flow configure` stores a value.
- Creating a graph path silently creates missing parent directories, but graphs appear in the visible tree only after their subtree contains canonical documents.
- Graph counts shown by the GUI are derived counts in the format `3 direct / 11 total`.

## Browser GUI Details

`flow service` opens a desktop-oriented workspace in the browser: a left rail, a center pane that stacks open documents as a thread, and a right rail for the contextual editor and Info panel.

- The left rail contains search and the Home, Inbox, Pinned blocks, Pinned graphs and Content entries, all in one sentence-case label style.
- The Search panel accepts one Elasticsearch-style query string across titles, descriptions, labels, bodies, graph paths, ids, task status, and command names. Results are ranked by field relevance and carry explicit type labels such as `Home`, `Note`, `Task`, and `Command`.
- The center pane shows Home by default and switches to the selected graph canvas when you choose a graph. Opening a document renders it as the first panel of the center thread stack; following a reference or clicking a link appends another panel, so several documents can stay open side by side.
- Switching to a different workspace (including from the global workspace selector) resets the center pane to Home for that workspace and refreshes the index before loading tree/canvas data, so graph and document changes are reflected.
- While a workspace switch is in flight, the bottom of the left sidebar shows `Loading workspace...` until the refreshed workspace snapshot is applied.
- The right rail hosts the **Info** context panel and can also show a document (for example when an Inbox row is opened); the center pane keeps the thread stack.
- The left and right split bars are draggable, and their width ratios persist in `.flow/flow.db`.
- The settings dialog includes an export action to download the entire current workspace data as a zip archive.
- The settings dialog includes a dedicated `Workspaces` section for viewing and de-registering tracked local workspaces.
- The settings dialog includes an `About` section that shows Flow version, license, and copyright information.

Graph canvas behavior:

- Home is never rendered as a graph canvas.
- Selecting a graph opens an infinite canvas for that graph scope.
- Notes, tasks, and commands share the same canvas card structure and are differentiated by type color and label.
- Each card stacks a meta row (type badge, task status pill, edit pencil), title, description, and a footer with the graph name (with its color dot) and the start/due date chips. The default card height is 176px so this stack fits without cropping.
- The edit pencil is always shown on note, task, and command cards; it edits the Markdown content inline. Save with the button or `Ctrl/Cmd + Enter`, cancel with `Escape`. The edit is stored through the normal document update path.
- Single click selects a node and highlights directly connected edges only.
- Double click on a card opens its document in the right-side editor without recentering or zooming the canvas. Editing content inline starts only from the pencil button.
- Drag any of the four edges or four corners to resize a card. Dragging the left or top edge keeps the opposite edge fixed, so the node position moves with the size change. Resizing persists in `flow.db` like moving.
- Resized cards switch to a split layout with a title input and an expansion section.
- Right-clicking a node opens its menu with **Open in right pane** and **Open full view**, alongside color, run, export, and delete actions.
- Subgraphs of the selected graph are drawn as nested component frames (`architecture` containing `architecture/api` containing `architecture/api/handlers`), so a graph reads as an architecture diagram. The toolbar boxes button toggles the frames.
- Shift-click nodes to select a group, then use **Section** in the selection action bar to group them into a manual canvas section. A section is a named container drawn behind its member cards, follows the cards when they move, and is renamed inline in its header. The header's remove button deletes the section without touching the documents.
- Sections and their membership persist in `flow.db` (`graph_canvas_sections`) per graph; their rectangle is derived from the live member positions rather than stored.
- The toolbar branch button filters the canvas to dependency links only, hiding inline-reference edges; toggle it off to see every edge again.
- Dragging moves nodes freely; persistence happens on drag end.
- Only cards inside the viewport (plus a screen-size margin) are mounted, so graphs with hundreds of nodes stay responsive; panning or zooming mounts the cards that come into view. React Flow's own invisible node and handle layers are culled the same way. Edges outside the viewport are culled too, and each edge path is cached per endpoint positions, so panning and zooming reuse it instead of re-routing every edge on every frame. Cards sit in one world-space container that carries the pan/zoom transform, so a viewport frame moves a single layer instead of rewriting every card transform, and the card list plus row actions keep stable identities so viewport frames do not re-render them. Component frames and sections keep the full node list, so their geometry is unaffected.
- Dragged positions and per-graph viewports are stored in `flow.db` (`graph_layout_positions`, `graph_layout_viewports`), not in the derived index and not in Markdown.
- If a node has no saved position, Flow seeds placement from graph relationships using layered columns derived from incoming and downstream links.
- Cycles use a stable pseudo-topological fallback based on creation time so unsaved layouts stay predictable.
- Graph rows in the content tree include a menu action to download that graph directory as a zip archive.

Editing behavior:

- Home, notes, tasks, and commands all support a shared optional `description` field.
- `description` is shown in the Home surface, the right-side document panel, and search results.
- The browser editor is WYSIWYG for Home bodies and graph document bodies.
- Typing `/` at the start of any empty block — a paragraph or a list item at any depth — opens the slash-command menu. In a block that already has text, `/` offers only the calendar commands (Date, Date and time, Pick date…) and inserts the entry at the caret between the text. Its rows are grouped under **Basic blocks**, **Lists**, **Media & embeds**, **Diagrams**, and **Calendar**, and cover every block the per-block `+` toolbox offers (text, headings 1–3, lists, checklist, toggle, quote, table, divider, code, math, Mermaid, Excalidraw, image, attachment, PDF, command, dates). Arrow keys move through the list (which scrolls to keep the choice visible), typing filters it, and a section's own name is searchable (`/dia`). A list command chosen inside a list item keeps that item's depth. An image chosen there stays in that item's own block: the picture goes under the item's text, inside the same list row, so the item keeps its marker and no new block appears. Other blocks (table, diagram, PDF, code) cannot sit inside an item's text: they become a child of the item, one level more than the item, so they sit under it one step right of its text. Tab / Shift+Tab then indent and outdent such a block like any other item.
- Selecting text opens a floating toolbar for inline formatting such as bold, italic, links, highlight, text colour, and `[[document]]` references.
- `Tab` / `Shift+Tab` indents or outdents the block under the caret for every block type except list items, which nest their own list instead. The block settings (drag-handle) menu also offers **Indent** / **Outdent**. The level is stored in the block's tune data and carried in Markdown as an `<!-- flow-indent: N -->` line.
- An image has no caption field unless it already carries one: the caption is optional, and the block settings menu can turn it on or off. Selecting an image (click, or the arrow keys) shows a corner grip that resizes it between 15% and 100% of the column; the block settings menu adds **Align left**, **Align center**, **Full width**, and **Reset image size**. Width and alignment live in the block's tune data and travel in Markdown as `<!-- flow-image-width: N -->` and `<!-- flow-image-align: … -->` lines.
- A picture inside a list item's own text (the one the `/` menu puts there) resizes through its own corner grip: point at the picture, drag the grip, or use ← / → on it; a double-click returns it to the picture's own size. The width rides in the item's content and travels in Markdown as `<img src="…" alt="…" style="width: N%">`. A click on the left half of the picture puts the caret in front of it, a click on the right half puts the caret behind it, so text can go on either side.
- To put a file in a note, type `/pdf` for a PDF reader or `/attachment` for any other file, then use **Choose a PDF** (or drop a PDF on the block) and **Select file to upload**. Images use `/image`.
- A PDF block reads the file inside the note: **Read here** opens the reader, `−` / `+` / **Fit** change the zoom, and the grip under it drags the reader height. Select text and pick a colour to highlight it; click a highlight to write a note on it or to delete it. The highlights and notes are listed above the pages, and a click on a row jumps to its page. Zoom, height, highlights and notes are saved in the block and travel in Markdown as one `<!-- flow-pdf: {…} -->` line.
- The right sidebar's **Index** view lists a document's headings; the footer's **Show index** button opens it, and the back arrow (or `Ctrl/Cmd + Shift + \`) returns to the content tree.
- Highlight is persisted as inline HTML `<mark>` inside the canonical Markdown body.
- Rendered markdown views include fold/unfold toggles for nested list branches.
- The editor stores one `list-item` block per bullet, numbered, checklist or toggle item; the Markdown body remains the source for CLI authoring and export.

### List item keyboard model

Bullets, numbered lists, checklists and toggle lists are made of one block per item and share one keyboard model:

- `Enter` splits at the caret and inserts a sibling item; the nested children follow the text that moves to the next line. `Enter` at the end of a line moves no text, so the children stay on the item and the new item lands after them.
- `Enter` on an empty item continues the list with an item at the same depth, nested items included. `Backspace` at the start of an item outdents it; when no list item is above, a filled item becomes a paragraph (its text is kept) and an empty one is removed.
- `Tab` indents the item and every following deeper block, `Shift+Tab` outdents them. On a top-level item `Shift+Tab` moves the line out of the list: it becomes a paragraph in place (an empty line becomes an empty paragraph), so the caret stays on that line.
- Indented blocks nest too: an image, table or diagram indented with `Tab` counts as a child of the item above it, moves with the subtree, and hides when that toggle collapses.
- A toggle item expands or collapses when you click its chevron; collapsed items hide every following block deeper than themselves. Insert any list marker from the `/` menu; the keyboard chords `Ctrl/Cmd + Shift + 7 / 8 / 9` turn the current block into an ordered, bullet, or task item.
- Each item has its own identity and creation date, so pinning acts on one item, not the whole list. Dragging a block moves that item alone; its deeper followers stay in place, and inline formatting applies within the current item only.

### Keyboard model

The editor follows the Confluence and Docmost conventions where Flow has the matching block:

- `Ctrl/Cmd + B` / `I` bold and italic, `Ctrl/Cmd + E` inline code, `Ctrl/Cmd + Shift + S` strikethrough, `Ctrl/Cmd + K` link. The link chord acts on a text selection and opens the link input; with no selection the same chord opens the command palette.
- `Ctrl/Cmd + Alt + 0 / 1 / 2 / 3` paragraph and headings 1–3; `Ctrl/Cmd + Shift + 7 / 8 / 9` ordered, bullet, and task lists; `Ctrl/Cmd + Shift + B` quote; `Ctrl/Cmd + Alt + C` code block.
- At the start of an empty paragraph, a Markdown marker plus `Space` becomes the block: `#`–`###` headings, `-` or `*` bullet, `1.` ordered, `[]` task, `>>` toggle, `>` quote, ``` code, and `---` divider.
- `Tab` / `Shift+Tab` indent and outdent the block under the caret (list items nest their own list). On Linux the browser may report Shift+Tab as `ISO_Left_Tab`; the editor treats both as the same key, so the caret never falls through to Editor.js's block navigation.
- `Shift + Enter` inserts a line break inside a block, including inside a list item, and the break survives save and reload. In list items, `Enter` inserts a sibling, and `Backspace` at the start outdents or leaves the list.
- `ArrowUp` / `ArrowDown` move the caret between blocks. At the first or last line of a block the caret steps into the next block, including the blocks that hold no text: an image, diagram, PDF or divider is selected (outlined) and shows a blinking caret in front of it.
- Typing a character while such a block is selected opens a line above it and puts the character there, so text can go before an image as well as after it.
- `Backspace` / `Delete` on a selected block removes it. `Backspace` at the start of the line under it removes it too. The selected block shows a delete button for the mouse.
- A selected image or diagram takes `Tab` / `Shift+Tab` to indent and outdent it. `Tab` puts it under the block above, so a picture after a list item becomes that item's child; `Shift+Tab` takes one level off. Clicking a picture selects its block, clicking its caption keeps the caret there, and clicking an image inside text keeps the caret in that text.
- In a code block, `Tab` / `Shift+Tab` indent and outdent the code at the caret (or every selected line). With focus outside the code textarea, the same keys indent and outdent the block instead.

### Document properties

The properties panel for the active document edits its **Description**, **Tags**, and **Node color**, plus the document's type fields (task status, or a command's name, environment, and run script). Links are split by direction:

- **Outgoing links** — links this document declares to others; the composer adds one and each row edits the link type and context or removes the link.
- **Incoming links** — documents that link here.

Clicking a link in either group opens that document in the thread. The panel only ever edits outgoing links; incoming links are read-only.

### Info and backlinks

When a document is open, the right-rail **Info** button opens a read-only context panel. It shows the document type, graph, status, word count, creation and update times, description, and tags, plus three reference groups:

- **Links** — outgoing links declared in the document metadata.
- **Mentions in this note** — `[[...]]` references in the body.
- **Backlinks** — documents that reference this one, combining declared note-to-note links with resolved inline mentions and non-note links.

Clicking a link or backlink opens that document in the right rail; clicking the graph name opens the graph. Backlinks are served by `GET /api/backlinks?id=<document-id>` from the derived index's reverse-reference table.

### Command palette and quick switcher

Press `Ctrl/Cmd + K` anywhere to open the command palette, or `Ctrl/Cmd + O` to open the quick switcher.

The command palette lists workspace actions: quick capture, Home, Inbox, Pinned blocks, workspace search, calendar, creating a note or task in the current graph, opening Info and backlinks for the selected document, and settings. Type to filter, use `↑`/`↓` to move, and `Enter` to run an action. The list only offers actions that make sense in the current context; for example, note and task creation appear only while a graph is open, and Info appears only while a document is selected.

The quick switcher searches document titles, descriptions, and bodies through the existing search API, and filters graph names locally. With an empty query it lists graphs; typing adds a **Documents** section. Selecting a graph opens its canvas, and selecting a document opens it in the center pane. Both overlays close with `Escape` or a click outside.

### Quick capture and Inbox

Press `Ctrl/Cmd + Shift + N` anywhere, or choose **Capture** on the **Inbox** page, to save a note without picking a graph. The dialog takes an optional title and a body; the first non-empty body line becomes the title when the title is blank. Captures are stored as notes in the dedicated `inbox` graph and appear on the **Inbox** page in the sidebar, between Home and Pinned blocks.

Inbox rows open the note in the right rail so the Inbox stays visible, and each row has a **File into** picker listing the other graphs. Filing moves the note with the normal document move path; the note leaves the Inbox and the sidebar badge updates. The `inbox` graph is hidden from the Content tree because the Inbox row is its only entry point.

Captured tasks show their status and a check button that marks them **Done** in place. **Open tasks only** filters the list to tasks that are not Done or Success while leaving captured notes visible; the filter stays available when it hides every row, so it can be turned back off.

### Pinned blocks

Pin a block from its settings menu (`⋮⋮` → **Pin**); the entry becomes **Unpin** while the block is pinned, and a small pin appears at the start of the block. Pinned blocks appear on the **Pinned blocks** page in the sidebar, below Inbox. Rows are grouped by the day the block was created, newest first; a page lists 20 pins with Previous/Next controls. Clicking a row opens the document and scrolls to that block with a brief highlight. The pin button on a row removes it immediately (the count badge and the page update), and pinning survives app restarts because pins are stored in the workspace database. Blocks created before this feature show the date their document was created, which is the earliest recoverable timestamp. The block settings entry is available for every block type, including paragraphs, headings, list items, quotes, tables, code and embeds.

Graphs use the same **Pin** / **Unpin** vocabulary: choose **Pin graph** in a graph row's more-actions menu to add the graph to the **Pinned graphs** section of the graph tree, and **Unpin graph** to remove it. A graph pin is a sidebar shortcut stored in the browser's local storage; it does not change the graph or its documents.

### Block authoring without the GUI

Every block the `/` menu inserts is authored through a document's Markdown body, so `flow create --body`, `flow update --body`, and `flow node update --body` (or their `--body-file`/stdin forms) cover the whole menu from the CLI. The markdown spellings are the contract (`internal/blockjson` and `frontend/src/blockEditor/markdownCodec.ts` implement both sides):

| `/` menu block | Body spelling |
|---|---|
| Paragraph, Heading 1–3 | plain text; `#` through `###` (deeper headings stay a `rawMarkdown` block) |
| List item (bullet, numbered, checklist) | `-` / `1.` nesting by indentation; `- [ ]` / `- [x]` for tasks. Every item imports as its own `list-item` block |
| Toggle item | a `-` list item whose text starts with `▾` (open) or `▸` (closed), children nested by indentation, e.g. `- ▾ Project` then `  - child` |
| Quote | `>` lines |
| Code | a fenced block with the language after the backticks |
| Table | a pipe table with a ` --- ` header row |
| Delimiter | `---` |
| Mermaid diagram | a fenced block with the `mermaid` language |
| Excalidraw drawing | fenced with `excalidraw`, holding the scene JSON envelope (`elements`, `appState`, `files`, `flowTitle`) |
| Math (KaTeX) | a fenced block with the `math` language |
| Image | `![alt](/api/files?path=…)` as its own paragraph |
| Attachment, PDF | `[name](/api/files?path=…)` as its own paragraph |
| Command | fenced with `flow-command`: a document id, then an optional task |
| Block indentation | an `<!-- flow-indent: N -->` line (N = 1–6) immediately before the block; the codec consumes it on import, so tables, images, diagrams and other blocks keep their indent through `flow export` → `flow import`. List items nest by indentation instead |
| Image width | an `<!-- flow-image-width: N -->` line (N = 15–100, a percentage of the image column) immediately before the image, after any indent marker; the codec consumes it on import, so a resized image keeps its width through `flow export` → `flow import`. Images at their natural size write no marker |
| Image alignment | an `<!-- flow-image-align: center -->` or `<!-- flow-image-align: full -->` line immediately before the image, after the width marker; left-aligned images write no marker. Consumed on import, so alignment survives `flow export` → `flow import` |
| Inline formatting | `**bold**`, `*italic*`, `~~strike~~`, `code`, `<mark>`, and `<span style="color: var(--flow-ink-<tone>)">` (red, amber, green, teal, violet, slate); `[[document-id]]` references and `[YYYY-MM-DD](#flow-date?date=YYYY-MM-DD&entry=1)` calendar entries (the `/` trigger adds `&time=HH:MM` when time is included). Only these entry links reach the calendar pane; a date that merely appears in prose or a heading does not |

Image, attachment, and PDF blocks need an uploaded asset first: run `flow upload --file <path> --document <id> --format markdown` and put the line it prints in the body. Any construct the codec does not model survives verbatim in a `rawMarkdown` block, so authoring never loses content.

## Markdown Frontmatter

Flow stores Home, notes, tasks, and commands in `.flow/flow.db` as rows: metadata columns plus an Editor.js block JSON body. `flow export` renders each row as Markdown with YAML frontmatter and `flow import` reads that shape back, so these fields describe both the stored document model and the exported frontmatter.

A link created with `flow node connect` is recorded on the source document with optional context and relationship tags; the derived index projects it as an edge. Inline `[[...]]` references in a body are indexed as references too.

Common fields used by all document types:

- `id`: required unique document identifier inside the workspace
- `type`: document kind, one of `home`, `note`, `task`, or `command`
- `title`: human-readable label shown in CLI and GUI views
- `description`: optional short summary shown in GUI panels and search results
- `tags`: optional list of labels for classification
- `createdAt`: optional creation timestamp string
- `updatedAt`: optional last-update timestamp string

Graph-backed fields used by notes, tasks, and commands:

- `graph`: graph path metadata normalized to the document's filesystem location

Home-specific fields:

- `id`: always `home`
- `type`: always `home`
- `title`: Home title shown in the middle panel
- `description`: optional Home summary shown in the Home surface and search results

Note-specific fields:

- `links`: optional list of related document IDs; note-to-note links are treated as note relationships, and cross-type links stay soft relationships in the derived index

Task-specific fields:

- `status`: optional task state, one of `Ready`, `Running`, `Done`, `Success`, `Failed`, or `Interrupted`
- `session`: optional claim owner token recorded by `flow roadmap --claim` while the task is `Running`; empty for unclaimed tasks
- `session-at`: optional RFC3339 UTC timestamp of when the claim was taken; claims older than 4 hours (tunable) surface as stale with resume/revert/handoff options
- `links`: optional list of related document IDs that do not affect readiness

Command-specific fields:

- `name`: required short name used by `flow run <name>`; must be unique across the workspace
- `links`: optional list of related document IDs that do not affect readiness
- `env`: optional map of environment variables merged over the current process environment when the command runs
- `run`: shell command string executed from the workspace root for legacy command nodes. A command node whose body is a Taskfile defines its tasks there instead, and `flow run <name> [task] [--list]` runs or lists them.

Examples:

```yaml
---
id: note-1
type: note
graph: notes
title: Architecture
description: Notes about the system structure and design choices
tags:
  - design
links:
  - task-1
createdAt: 2026-03-17T10:00:00Z
updatedAt: 2026-03-17T11:00:00Z
---
```

```yaml
---
id: task-1
type: task
graph: development/parser
title: Build parser
description: Implement the first parsing pass and wire it into the CLI flow
status: Ready
links:
  - note-1
---
```

```yaml
---
id: cmd-1
type: command
graph: release
title: Build binary
description: Produce the release binary for local verification
name: build
links:
  - note-1
env:
  GOOS: linux
  GOARCH: amd64
run: go build ./cmd/flow
---
```

```yaml
---
id: home
type: home
title: Home
description: Workspace home document
---
```

## Graph Tree Behavior

The graph tree is derived from stored document paths under `data/content/` rather than from a separate graph registry.

- A document whose stored path is `data/content/development/parser/build.md` belongs to the `development/parser` graph even if its `graph` value says otherwise.
- Parent graph nodes such as `design` and `development` remain visible when descendants contain documents, even if no document sits directly in the parent graph.
- Empty graphs are omitted from visible graph trees in the CLI and GUI.
- A graph can be pinned from its row menu (**Pin graph**); pinned graphs appear in the **Pinned graphs** section above Content, outside their normal tree position. The pin is stored in the browser's local storage and never changes the stored document paths.
- Home is a separate top-level surface and is excluded from graph counts.

## CLI Command Reference

Core commands:

- `flow`
  - Runs standard CLI behavior.
- `flow init`
  - Initializes local workspace files and folders and registers the workspace with the global workspace. In a terminal, it then asks once whether to install the generic Flow skill into `.agents/skills/` and add the managed `AGENTS.md` section (default: yes); no workspace-mode question — use `flow skill init --local --mode <name>` for a `note` or `pm` variant. Non-interactive runs print a `flow skill init --local` hint instead.
- `flow configure [options]`
  - Writes workspace settings to `flow.db`. Options: `--gui-port <port>`, `--appearance <system|light|dark|solarized-dark>`, `--panel-left-ratio <0..1>`, `--panel-right-ratio <0..1>`, `--command-timeout <duration>`, `--graph-color <graph>=<color>` (repeatable; an empty color clears it), `--graph-canvas <graph>=<on|off>` (repeatable; `off` clears it), `--jira-host <url>`, and `--jira-project <key>` (repeatable). Graph-scoped flags require the graph to exist, and panel ratios must stay below `0.9` combined.
  - With no options it prints the current configuration (port, appearance, panel ratios, command timeout, graph colors, and canvas flags) instead of changing anything.
- `flow -g configure --workspace <absolute-path> [options]`
  - Configures the global workspace location and, with any setting option, the global workspace settings. With only `--workspace` it just registers the locator; with no options at all it prints the global workspace configuration.
- `flow service`
  - Starts the service and opens the browser.
- `flow service stop`
  - Stops a running service.
- `flow desktop`
  - Starts the desktop app in the background and returns immediately.
  - On Linux, touchpad pinch over the graph canvas zooms the canvas at the gesture position instead of zooming the whole window; pinch elsewhere in the window does nothing.
- `flow desktop stop`
  - Stops the running desktop app.
- `flow create <note|task|command> ...`
  - Creates documents (requires `--file --graph`; command also requires `--name --run`). IDs are auto-derived as `<graph>/<file>`. `--body` takes the Markdown body; `--body-file <path|->` reads the same body from a file, or from stdin with `-`.
- `flow update --path <relative-path> ... [--json]`
  - Updates document fields by path: `--id` (new id), `--graph` (move), `--title`, `--description`, `--created-at`, `--updated-at`, `--body`/`--body-file`, `--tag`, `--reference`, `--status`, `--start`, `--due`, `--name`, `--env`, `--run`. `--json` prints the changed document.
- `flow upload --file <path> [--document <id|path>] [--name <name>] [--format <url|markdown|json>]`
  - Stores a local file for an editor **image**, **attachment**, or **PDF** block: the bytes are inlined in the store beside the document (or in `data/uploads` without `--document`), and the command prints what a body needs to embed them. `--format url` (default) prints the `/api/files?path=…` URL, `--format markdown` prints the block markdown line, and `--format json` prints `path`, `url`, `block`, and `markdown`.
- `flow delete --path <relative-path> | --id <node-id> [--force] [--dry-run] [--json]`
  - Deletes a document by path or id; `--force` strips dangling `[[...]]` references from referencers first; `--dry-run` reports the target without changing anything.
- `flow home get [--json]` / `flow home set [--title <text>] [--description <text>] [--body <markdown>] [--body-file <path|->] [--json]`
  - Reads or updates the workspace Home document. `set` keeps fields you do not pass.
- `flow pin list [--offset <n>] [--limit <n>] [--json]` / `flow pin add --document <id> --block <block-id> [--json]` / `flow pin remove --document <id> --block <block-id> [--json]`
  - Lists, adds, and removes pinned blocks.
- `flow commands [--json]`
  - Lists every command, subcommand, usage line, and flag; `--json` returns the full catalog for agents and tools.
- `flow skill list`
  - Lists the skills embedded in the binary.
- `flow skill content [--skill <name>]`
  - Prints an embedded skill (default: the record-keeping skill, alias `record-keeping`), using `design/YYYYMMDD-NNN-<type>-<title>` and `development/YYYYMMDD-NNN-<type>-<title>` record keeping conventions.
- `flow skill init [--project] [--local] [--force] [--quiet] [--skill <name>] [--mode <name>]...`
  - Writes embedded skills to the global agent skills directory `~/.agents/skills/` (default) or the current workspace's `.agents/skills/` with `--project` (or its alias `--local`); `--skill` restricts to a single skill; existing files are skipped unless `--force`. Local installs also create or update a marker-managed Flow section in the workspace `AGENTS.md`: if the file already has non-Flow content and stdin is a terminal, you choose to rewrite, append, print only, or exit (non-interactive runs append). `--mode` composes the flow skill for one or more workspace modes (`dev`, `note`, `pm`; default `dev`, repeatable — e.g. `--mode note --mode pm` combines them; any selection containing `dev` yields the full skill) — `note` relaxes sub-graph naming for free-form notebooks, `pm` adds read-only discipline for synced external nodes.
- `flow roadmap [--graph <slug>] [--next] [--claim] [--session <token>] [--stale-hours <n>] [--json]`
  - Roadmap summary across development graphs: per-feature progress and readiness gaps, plus the next-ready queue ordered by dependency layer. `--next` prints a full execution packet for the next ready task; `--claim` atomically claims it (status `Running`, session stamped); stale claims surface resume/revert/handoff options instead of blocking.
- `flow search [--limit <n>] [--graph <graph>] [--feature <feature>] [--type <note|task|command>] [--tag <tag>] [--title <text>] [--description <text>] [--content <text>] [--compact] [query]`
  - Indexed search using an Elasticsearch-style query string (`title:parser AND -label:archive`, `"retry budget"`, `status:Done AND updated:[2026-09-01 TO *]`, `_exists_:description`). Field filters and the graph/feature/type constraints combine with the query using AND and are applied before `--limit`; `--compact` prints IDs only.
- `flow run <command-id-or-short-name> [task] [--list]`
  - Runs a command document: the default Taskfile task, a named task, or the task list with `--list`. Legacy `run` command nodes execute their single shell step.

Node subcommands:

- `flow node read --id <node-id> [--graph <graph>] [--format json|markdown]`
  - Reads one node view (includes body and linked edge info).
- `flow node content --id <node-id> [--graph <graph>] [--line-start <n>] [--line-end <n>] [--format text|json]`
  - Reads full body content or a specific line range.
- `flow node list [--graph <graph>] [--feature <feature>] [--tag <tag>]... [--status <Ready|Running|Done|Success|Failed|Interrupted>] [--start-before <date>] [--start-after <date>] [--due-before <date>] [--due-after <date>] [--limit <n>] [--compact] [--format json|markdown]`
  - Lists nodes using graph/feature/tag/status filters; requires `--graph` or at least one filter. Date filters are inclusive, match tasks only, and never match a task with no date.
- `flow node edges --id <node-id> [--graph <graph>] [--format json|markdown]`
  - Lists edges touching a node.
- `flow node neighbors --id <node-id> [--graph <graph>] [--format json|markdown]`
  - Lists neighbor nodes around a node.
- `flow node create <note|task|command> --file <name> --graph <graph> [--type <type>] ... [--json]`
  - Same flags as `flow create`, under the canonical node command family. `--type` may replace the positional type.
- `flow node update --id <node-id> | --path <relative-path> ... [--json]`
  - Updates one node by id or path (supports `--title --description --body --body-file --status --start --due --tag --reference --name --env --run`, plus task claim fields `--session` and `--session-at`; empty values clear the claim).
- `flow node delete --id <node-id> | --path <relative-path> [--force] [--dry-run] [--json]`
  - Deletes a node by id or path; `--dry-run` reports the target without changing anything.
- `flow node move --id <node-id> --to-graph <graph> [--to-file <name>] [--dry-run] [--json]`
  - Moves a node to another graph and updates its id and path. A node with outgoing links cannot move across graphs.
- `flow node merge --id <target-id> --from <other-id> [--from <other-id>]... [--json]`
  - Appends the other documents' bodies into the target and deletes them.
- `flow node connect --from <node-id> --to <node-id> --graph <graph> [--context <text>] [--relationship <tag>]... [--json]`
  - Creates a directed node link with optional context and relationship tags.
- `flow node disconnect --from <node-id> --to <node-id> --graph <graph> [--json]`
  - Removes a directed node link.

Graph subcommands:

- `flow graph create <graph> [--json]`
  - Creates a graph directory (for example `design/20260101-001-NOTE-x`).
- `flow graph rename <old-graph> <new-graph> [--json]`
  - Renames a graph, updates every document path inside it, and rewrites inline-reference breadcrumbs.
- `flow graph delete <graph> [--dry-run] [--json]`
  - Deletes every document in the graph and its nested graphs, strips dangling references, and reports the document count on `--dry-run`.
- `flow graph path --from <node-id> --to <node-id> [--directed] [--format json|markdown]`
  - Finds the shortest path between two nodes; `--directed` follows edges only in their declared direction.
- `flow graph validate [--graph <graph>] [--format json|markdown]`
  - Checks node-type × relationship compatibility for `depends-on`, `maps-to`, `evolves-from`, and `supersedes` edges. Warnings are advisory; error-severity violations exit non-zero.

Workspace, tracker, and store commands:

- `flow -g workspace list`
  - Lists the global workspace and every tracked local workspace.
- `flow sync configure [--service <service>] [--alias <alias>] [--host <url>] [--email <email>] [--token <token>] [--project <key>]...`
  - Writes tracker settings to `flow.db` and the token/email to `.flow/config/credentials`.
- `flow sync [--service <service>] [--alias <alias>] [--project <key>]... [--json]`
  - Mirrors tracker issues into read-only `external/<service>/<PROJECT>/` nodes. The service comes from `--service` (default `jira`); positional service names such as `flow sync jira` are rejected.
- `flow import [--in <dir>] [--store <path>] [--no-backup] [--prune] [--dry-run] [--prefer store|markdown]`
  - Imports a Markdown tree (default: the workspace `.flow/data`) into the canonical store, after a timestamped backup unless `--no-backup`.
- `flow export --out <dir> [--store <path>]`
  - Writes every stored document and its inlined assets to a Markdown tree, atomically replacing `--out`. `--out` is required.

Global mode is supported by prefixing commands with `-g`, for example `flow -g init` and `flow -g service`.

Agent-oriented usage patterns:

- Use compact output for planning loops and ID collection:
  - `flow node list --feature development --status Ready --compact`
  - `flow search --tag planning --type task --compact`
- Pull only the lines needed for edit context:
  - `flow node content --id task-1 --line-start 80 --line-end 120`
- Use a query expression before opening full node views:
  - `flow search 'title:parser' --graph development/parser`
  - `flow search 'description:migration' --feature development`
  - `flow search '"retry budget"' --type note`
  - `flow search 'status:Done AND -label:archive' --compact`

## Local Development

Toolchain:

- Go `1.26.0` (see `go.mod`)
- Node.js `22.x`
- `npm`

Repository layout:

- `cmd/flow`: CLI entrypoint
- `internal/buildinfo/VERSION`: canonical project version used by the CLI and release scripts
- `internal/*`: Go application packages
- `frontend/`: React and TypeScript browser source
- `internal/httpapi/static/`: generated embedded frontend assets (git-ignored except `.gitkeep`)
- `scripts/build-release.sh`: release packaging script for a specific OS and architecture
- `scripts/sync-frontend-version.sh`: syncs `frontend/package.json` and `frontend/package-lock.json` to `internal/buildinfo/VERSION`
- `scripts/build-release-linux-amd64.sh`: compatibility wrapper for the Linux amd64 release build
- `scripts/install-local-release.sh`: local installer for the release archive matching the current machine
- `scripts/install-linux-amd64.sh`: compatibility wrapper for the Linux amd64 local installer
- `scripts/install.sh`: maintained source for the generated `flow-install.sh` release installer (the published asset; not published itself)

Common development workflow:

```bash
cd frontend
npm ci
npm run build

cd ..
go build ./cmd/flow
./flow version
go test ./...
```

The frontend build emits bundled assets into `internal/httpapi/static/`, and the Go binary embeds those assets for `flow service`.
These emitted files are generated each build and are not meant to be committed.
Plain `go build` uses the project version from `internal/buildinfo/VERSION` as-is.
Frontend builds sync `frontend/package.json` and `frontend/package-lock.json` from that same version via `scripts/sync-frontend-version.sh`, and release builds reuse the same source when stamping the CLI binary.
