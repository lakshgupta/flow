# Architecture

> **One sentence:** Flow is a local-first workspace whose content lives in a canonical SQLite database (`.flow/flow.db`), stored as Editor.js block JSON with Markdown as an export-only artifact, and CLI, web service, and desktop all share the same backend.

This doc is the **current, code-accurate** overview. For how to build/release, see `build.md` / `release.md`; for UI styling, see `DESIGN.md`.

---

## How to read this

1. **New to Flow?** → Start with [Design Principles](#design-principles) and [System Context](#system-context).
2. **Need to change code?** → Jump to [Component Responsibilities](#component-responsibilities) + [Multi-Surface Runtime](#multi-surface-runtime-cli-service-desktop).
3. **Working on graphs/presentation/editor?** → Go to [Graph Operations](#graph-operations) or [Presentation Mode](#presentation-mode).

> **Index**
> [Principles](#design-principles) · [Context](#system-context) · [Deployment](#deployment-model) · [Workspace](#workspace-architecture) · [Domain](#domain-model) · [Store](#store--derived-projections) · [Components](#component-responsibilities) · [Interfaces](#external-interfaces) · [Runtime](#multi-surface-runtime-cli-service-desktop) · [Flows](#core-flows) · [Graphs](#graph-operations) · [Presentation](#presentation-mode) · [Editor & UI](#editor-interaction--thread-ui) · [Invariants](#architectural-invariants) · [Workflow](#development-workflow--agent-skills)

---

## Design Principles

| Principle | What it means in code |
|---|---|
| **The database is canonical** | Every note/task/command lives in `.flow/flow.db` as Editor.js block JSON (`documents.body_json`). Markdown is a derived view. |
| **Configuration lives in the database** | Workspace settings (GUI port, appearance, panel widths, directory colors, canvas flags, command timeout, integration hosts/projects) live in `flow.db`. There is no `flow.yaml`; a legacy one is imported once and archived. |
| **Markdown is export-only** | `.flow/data/*.md` is written by `flow export` (and transient pre-upgrade snapshots) and read only by `flow import`/`flow export`. The normal path never reads it, and `flow import --prune` can empty `data/` of content entirely. |
| **Index is a derived cache** | `.flow/config/flow.index` is a projection of `flow.db`; it is never built from Markdown files and holds no user state of its own. |
| **Durable writes** | WAL + `synchronous=FULL`, one transaction per mutation, append-on-save `document_revisions` bounded by a retention policy, integrity checks, and a transient pre-upgrade rollback snapshot under `.flow/config/backups/` that is discarded once the upgrade succeeds. |
| **One domain, three shells** | `internal/core` holds business logic; `cmd/flow`, `internal/httpapi`, `internal/desktop` are thin adapters. |
| **Write DB first** | Mutations → validate → single DB transaction → refresh the derived index → return read model. |

---

## System Context

```text
  CLI (cmd/flow) ──┐
                    ├─► Backend (store ↔ derived index) ──► .flow/flow.db
  Service (browser) ┤          ▲                              + .flow/config/flow.index (cache)
                    │          │  JSON API (internal/httpapi)  + .flow/data/*.md (export only; assets are inlined in flow.db)
  Desktop (Wails) ──┘          └──► React frontend (frontend/src)
```

*User → CLI / browser / desktop → backend reads/writes `flow.db` → derived index refresh → response from the store. Markdown appears only in explicit export/import.*

---

## Deployment Model

**One binary per platform, frontend embedded.**

| Step | Detail |
|---|---|
| **Frontend build** | `frontend/` (Vite + React) → `internal/httpapi/static/assets/*` + `index.html` (git-ignored, except `.gitkeep`). |
| **Version** | `internal/buildinfo/VERSION` is the source; `scripts/sync-frontend-version.sh` syncs `frontend/package.json`; `-ldflags -X main.version=$VERSION` stamps the binary. |
| **Binary** | `go build ./cmd/flow` embeds `internal/httpapi/static` via `embed.FS` and serves it through `internal/httpapi`. |

### Release artifacts (binary-only)

No Apple signing, and CI publishes no `.deb`/`.dmg`. Built by `scripts/build-release.sh <os> <arch>` and `.github/workflows/release.yml`:

| Target | Archive | Contents |
|---|---|---|
| `linux/amd64` | `flow-<ver>-linux-amd64.tar.gz` | `flow` + `LICENSE` |
| `darwin/amd64` | `flow-<ver>-darwin-amd64.tar.gz` | `flow` + `LICENSE` |
| `darwin/arm64` | `flow-<ver>-darwin-arm64.tar.gz` | `flow` + `LICENSE` |
| `windows/amd64` | `flow-<ver>-windows-amd64.zip` | `flow.exe` + `LICENSE` |
| `windows/arm64` | `flow-<ver>-windows-arm64.zip` | `flow.exe` + `LICENSE` |

Each archive has a `.sha256`. Published alongside: `flow-install.sh`, generated from `scripts/install.sh` by `scripts/gen-flow-install.sh` — single source of truth and the only published installer asset (no manual copy, no separate `install.sh` asset).

**Installers:** auto-detect `OS/arch` (`FLOW_TARGET_OS`/`FLOW_TARGET_ARCH` override), pick `tar.gz` vs `zip`, verify SHA-256, install to `FLOW_INSTALL_DIR` (default `~/.local/bin`, `flow.exe` on Windows), and warn/hint if `INSTALL_DIR` is not on `PATH` (PowerShell `setx`, Bash/Zsh rc).

### Platform notes

* **Linux:** needs `libwebkit2gtk-4.1-dev` + `build-essential`; build tags `wails,production,gtk3` (Wails v3; without `gtk3` it targets GTK4/WebKitGTK 6.0).
* **macOS:** WebKit is system-provided; tags `wails,production` + `UniformTypeIdentifiers` framework.
* **Windows:** desktop cross-compile from Linux (`wails,production`, `CGO_ENABLED=0`) → `flow.exe`. Wails v3 on Windows is pure Go (`go-webview2`), so no `mingw`/cgo cross toolchain is needed; the installed WebView2 runtime supplies the loader DLL.
* **Cross-compiling:** Linux and Windows binaries can be built from any host with the right stack (Linux needs cgo + `libwebkit2gtk-4.1-dev`). macOS desktop builds need the Apple SDK, so they must run on a macOS host (`macos-latest` in CI); there is no Linux→darwin cross build without `osxcross`.
* **CI:** `build-frontend` builds assets once → `build-binary` matrix (5 targets: Linux on `ubuntu-latest`, macOS on `macos-latest`, Windows on `ubuntu-latest`) → `publish-release` via `softprops/action-gh-release`. Validation workflow dry-runs all targets.

> Local packages: `scripts/build-package-linux.sh` and `scripts/build-package-macos.sh` (with `packaging/linux/nfpm.yaml` and `packaging/macos/Info.plist`) turn an already-built release binary into a `.deb`/`.dmg`, as covered in `docs/build.md`. CI neither runs nor publishes them.

---

## Workspace Architecture

```text
.flow/
  flow.db            # CANONICAL store: documents (block JSON) + revisions + attachments + workspace configuration + workspace state (the version marker) + UI state
  config/
    flow.index       # derived SQLite projection of flow.db (never built from Markdown)
    gui-server.json  # GUI runtime state
    desktop-app.json # desktop-app runtime state (separate from the GUI service)
    backups/         # transient pre-upgrade rollback snapshots: <from-version>-<ts>/{flow.db,snapshot.json,markdown/}; removed after the migration succeeds
    credentials      # per-workspace API tokens (0600, git-ignored, e.g. jira:default, jira:j1)
  logs/              # per-workspace logs, 15-day rotation
  tmp/taskfiles/     # transient Taskfile YAML rendered from a command document so `go-task` can run it
  data/              # EXPORT-ONLY Markdown tree written by `flow export` (never read on the normal path; `flow import --prune` leaves no content here)
    home.md          # Home document, exported
    content/
      design/YYYYMMDD-NNN-<type>-<title>/*.md
      development/YYYYMMDD-NNN-<type>-<title>/*.md
      external/jira/<PROJECT>/*.md  # read-only mirrors from `flow sync`
```

* **Only the store is committed:** inside `.flow`, `flow.db` and the generated `.gitignore` are the committable pair; the derived index, runtime state, logs, backups, credentials, and temp files are all listed in that ignore file by `workspace.EnsureInitialized`, so a workspace never commits anything it can regenerate.
* **Store location:** the canonical database lives at `.flow/flow.db`, at the workspace root, so the directory name matches the artifact's role rather than singling out configuration. The derived cache and the non-canonical runtime files stay under `config/`. The first open of a workspace that still keeps the legacy `.flow/config/flow.db` checkpoints the legacy WAL and renames the database into place before the store is opened, so existing workspaces migrate silently; if a database exists at both paths, the new path wins and the legacy file is left untouched with a warning (nothing is deleted automatically).
* `.flow/data` is produced by `flow export` and pre-upgrade snapshots; `flow import` loads it (a first open of a legacy workspace imports it once, then treats the DB as canonical). `flow import --prune` goes further: it classifies every source file, backs the tree up, imports what is missing, and only then deletes the verified Markdown and inlines the non-Markdown assets — after which `data/` holds no content at all.
* Attachments (images, PDFs) live **in the store**: every upload writes the bytes to the `attachments` row (`path`, `document_id`, `mime`, `created_at`, `content`, `size`) through the single `workspace.SaveAsset` helper and creates no file on disk. `GET /api/files?path=…` serves the row's bytes, falling back to disk only for a legacy row with no inlined content or an untracked file, so a purged workspace still renders its images. **Deleting a document removes its rows** (a missing file is tolerated; unassociated uploads and files owned by another document are never touched), and a rename or graph move repaths its rows, carrying the bytes with them. `flow import --prune` backfills existing on-disk assets into rows, verifies each by read-back, and only then deletes the file.

* **Local vs Global:** same schema and behavior. Local resolves `.flow` next to the project; Global resolves the user-level path configured via `flow -g configure --workspace`.
* Both modes share discovery, indexing, and API contracts.

---

## Domain Model

| Type | Stored as | Key fields |
|---|---|---|
| **Home** | `documents` row (`id=home`) | `type=home`, `title`, `description`, `body_json` |
| **Note** | `documents` row | `graph`, `title`, `description`, `tags`, `body_json`, frontmatter (links, timestamps) |
| **Task** | `documents` row | + `status` (`Ready`→`Running`→`Done`/`Success`/`Failed`/`Interrupted`), `session`/`session-at` (claim) |
| **Command** | `documents` row | + `name` (unique), `env{}`, and either a `run` shell string (legacy single-step node) or a Taskfile in the body (`flow run <name> [task] [--list]`) |

All bodies are Editor.js block JSON in `documents.body_json`; `content_format` records the encoding. Markdown is rendered from the blocks for display and export.

**Relationships**

* `links: [id]` → canonical edges (frontmatter is stored on the row and projected).
* `[[...]]` in body → parsed into soft references (derived, not canonical).
* Graph membership is a **store column** (`documents.graph`), not a filesystem path; the graph tree/canvas are derived views. Rename/reparent updates the column and the stored path, so a move cannot strand a document.

---

## Store & Derived Projections

`internal/store` owns the canonical database (`.flow/flow.db`, WAL + `synchronous=FULL`). It holds `documents` (metadata + `body_json` block JSON + `content_format`), `document_revisions` (append-on-save snapshots, capped per document by `DefaultRevisionRetention` and by `PruneRevisions`), `attachments` (one row per asset: `.flow`-relative path, owning document, mime, created time, and — since schema v6 — the inlined `content` bytes and `size`, so the asset itself is canonical; written on upload, repathed when the asset moves, and removed with its document), and **workspace configuration, state, and UI state** — the singleton `workspace_config` row (port, appearance, panel ratios, command timeout, canvas flags, integration hosts/projects), the singleton `workspace_state` row (the Flow version that last opened the workspace, schema v7), `workspace_graph_directory_colors`, and graph layout (canvas positions and viewports). Configuration and state are read and written here, one transaction per mutation, and are never stored in separate files.

`internal/blockjson` is the Go markdown ↔ block-JSON codec (mirrors the frontend codec, lossless raw-block fallback); `internal/core` uses it for import/export and to derive a body for validation while the verbatim block JSON is what gets stored.

`internal/index` owns the derived index (`.flow/config/flow.index`), a projection built from `flow.db`:

* full-text + filtered search with an Elasticsearch-style query grammar (`title:parser AND -label:archive`, phrases, wildcards, ranges, `_exists_`)
* graph tree & canvas projections (the positions/viewports they render live in the store)
* layered task/command views
* node-centric reads, edge/neighbor lookups
* inline `[[...]]` → soft-reference resolution + reverse lookups

Reads share a bounded pool of open SQLite handles — one per index file, validated by file size + mtime, LRU-evicted when idle, and invalidated when a rebuild renames a new index into place — so a query reuses a connection instead of opening the file per call. A rebuild decodes documents and resolves inline references through a bounded worker pool (`min(NumCPU, 4)` workers).

> Invariant: `flow.index` is a cache projected **from `flow.db`** via the store projector registered by `internal/core`; the derived index is never built by scanning Markdown files, and index state is never canonical. `internal/index` carries **no Markdown scanner at all** — the old `index.Rebuild` file walker is gone, and `TestProductionFilesDoNotReadMarkdown` parses the package's production files and fails the build if anything reintroduces `markdown.ParseDocument`, `os.ReadFile`, or a directory walk outside `collectGraphDirPaths` (directory *names* only, so an empty graph still projects). The fixture-driven rebuild that tests use lives in `markdown_fixture_test.go` and is compiled only for tests.

At startup, `internal/core.RunPreUpgrade` detects a version upgrade or pending schema migration and writes a rollback snapshot under `.flow/config/backups/` (a physical `flow.db` copy + portable markdown export) before anything mutates. The same guard runs for an explicit `--store <path>` target (`workspace.GuardStoreUpgrade`), so `flow import`/`flow export` cannot migrate a database outside the workspace without a rollback point. The snapshot is temporary: once the store opens successfully under the new binary — the canonical path records the running version, and an explicit `--store` is migrated by the guard itself — `core.DiscardPreUpgradeSnapshot` removes it so the workspace does not carry a second copy of its content; a failed migration leaves it in place. The database copy is the authoritative artifact: if the optional markdown export fails, the failure is recorded in `snapshot.json` (`markdown: false`, `markdownError`) while the database copy still covers the upgrade. The version that last opened the workspace lives in the store (`workspace_state`); the guard reads it through a read-only, non-migrating inspection (`store.WorkspaceVersionAt`), falling back to a legacy `config/version` file only for a pre-v7 database, so the snapshot decision always precedes the migration it protects.

---

## Component Responsibilities

### Backend

| Package | Role |
|---|---|
| `cmd/flow` | CLI parsing, flag/help handling, process orchestration |
| `internal/store` | Canonical `flow.db`: schema, transactions, CRUD, revisions, integrity/backup, health |
| `internal/workspace` | Discovery, path/config contracts, store-backed document load/mutations and bootstrap import |
| `internal/blockjson` | Markdown ↔ Editor.js block-JSON codec (Go) |
| `internal/markdown` | Frontmatter/body model used for parsing (import) and serializing (export); no longer a live read path |
| `internal/index` | Derived-index schema, store-projected rebuild, queries, projections. Production files contain no Markdown/file-reading path (guarded by a test); Markdown fixtures are rebuilt only from `_test.go` code. |
| `internal/graph` | Layering/composition for index & API |
| `internal/httpapi` | Loopback JSON API + static serving (embeds `static/`) |
| `internal/execution` | Env overlay + shell execution for commands |
| `internal/config` | Workspace config model, defaults, normalization, and validation; YAML parse/marshal is retained only for the one-shot import of a legacy `flow.yaml` (persistence now lives in `internal/store`) |
| `internal/credentials` | Per-workspace `credentials` (0600) read/write for `jira`/`aha` tokens per alias, `FLOW_*_TOKEN` env fallback |
| `internal/core` | **Shared orchestration** — `cli`/`server`/`desktop` agnostic |
| `internal/desktop` | Wails adapter: `runner.go`, `runner_wails.go` (`//go:build wails`) vs `runner_stub.go` (`!wails`), `backend.go`/`app.go`, `icon_*`/`linux_integration.go` |
| `internal/buildinfo` | `VERSION` constant |
| `scripts/*` | `build-release.sh`, `lib/version.sh`/`checksums.sh`, `sync-frontend-version.sh`, `install.sh`, `gen-flow-install.sh` (generates `flow-install.sh`) |

### Frontend (`frontend/src`)

| Area | Key files |
|---|---|
| Shell & layout | `App.tsx`, `MiddleContent.tsx`, `GraphCanvasSurface.tsx`, `ThreadPanels.tsx` |
| Editor & properties | `components/editor/RichTextEditor.tsx`, `DocumentEditorPane.tsx` |
| Editor inline tools | `components/editor/blocktools/{StrikeInline,ReferenceInline,TextStyleInline,HighlightInline,TextColorInline}.ts`, `lib/editorInkPalette.ts`, `src/blockEditor/inlineMarkdown.ts` (frontend half of the inline codec) |
| Graph visuals | `GraphTree.tsx`, `GraphCanvasOverlay*`, `HomeSurface.tsx` |
| Presentation | `lib/presentationNavigation.ts` (pure reducer + `buildOrderedPresentationGraph`), `hooks/usePresentationMode.ts`, `components/PresentationOverlay.tsx` |
| Canvas utils | `lib/graphCanvasUtils.tsx`, `lib/graphCanvasFrames.ts` (nested component frames from graph paths), `lib/graphCanvasSections.ts` (manual sections: derived container boxes from persisted membership), `lib/canvasCulling.ts` (viewport culling for the card and edge overlays), `lib/graphCanvasEdgeGeometry.ts` (per-edge world-space path cache, rebuilt only when an endpoint node or the edge state changes), `lib/canvasZoom.ts`, `lib/exportPdf.ts`, `lib/imageUploader.ts` |

> Frontend holds **transient** UI state; persistence & invariants live in backend.

---

## External Interfaces

* **CLI:** `flow init`, `flow configure`, `flow create/update/delete`, `flow search`, `flow node ...`, `flow graph path|validate`, `flow run`, `flow roadmap`, `flow service [stop]`, `flow desktop [stop]`, `flow skill ...`, `flow sync` (tracker mirrors), `flow upload` (editor assets), `flow import`/`flow export`, `flow -g workspace list`.
* **HTTP API** (`internal/httpapi`): workspace/home/document/graph CRUD, canvas & layout persistence, search/node views, reference lookups, UI controls. Used by both web and desktop — no direct frontend filesystem access.
* **Installer:** `curl -fsSL .../flow-install.sh | bash` (latest) or `bash flow-install.sh 0.12.3`. Env: `FLOW_INSTALL_DIR`, `FLOW_RELEASE_REPO`, `FLOW_RELEASE_BASE_URL`, `FLOW_TARGET_OS`/`ARCH`, `FLOW_INSTALL_DRY_RUN`.
* **Sync:** `flow sync --service jira --alias <alias>` mirrors to `external/jira/<PROJECT>/`. Host/projects live in the workspace store (`flow.db`) per workspace; tokens live in `.flow/config/credentials` (0600, per-workspace, `jira:<alias>` → `email`/`token`), with env override `FLOW_JIRA_API_TOKEN` / `FLOW_JIRA_API_TOKEN_<ALIAS>` / `FLOW_JIRA_EMAIL`. Global vs local: `flow sync` uses local workspace, `flow -g sync` uses global workspace — each has its own `flow.db` + `credentials`. Configure via `flow sync configure --service jira --alias j1` (interactive like `aws configure`: prompts for host, email, hidden token, projects; `--host`/`--email`/`--token`/`--project` for non-interactive) or legacy `flow configure --jira-host` (default alias).

---

## Multi-Surface Runtime (CLI, Service, Desktop)

All three share `internal/core`.

* **CLI:** direct command execution.
* **Service:** `flow service` spawns `--serve-internal` child, allocates per-workspace loopback port, opens browser. `flow service stop` shuts it down.
* **Desktop:** `flow desktop` resolves local/global scope via `internal/workspace`, bootstraps the store (importing legacy Markdown once), builds `desktop.Backend` context. `runner_stub.go` returns a friendly error unless built with `wails`; `runner_wails.go` reuses `httpapi.NewMux` as the Wails v3 `Assets.Handler` so the React app is unchanged. Bound Go methods reach the frontend through `frontend/src/lib/wailsBindings.ts`, which calls them by fully qualified name via `Call.ByName` on the runtime served at `/wails/runtime.js`.

**Workspace switching:** opens the selected workspace's store and projects its derived index before returning workspace/graph data, so both service and desktop reflect the canonical DB immediately. A `Loading workspace...` indicator covers the switch.

**Branding:** Linux uses `internal/desktop/assets/flow_logo_linux.png` → `~/.local/share/applications/flow.desktop` plus hicolor icons at every standard freedesktop size; macOS Dock icon via `applyMacOSDockIcon()` for raw-binary runs and an `.icns` bundle; Windows embeds `packaging/windows/flow.ico` through `cmd/flow/rsrc_windows_<arch>.syso`. Program split stays clean: `internal/core` (logic), `internal/httpapi`/`cmd/flow`/`internal/desktop` (adapters).

---

## Core Flows

**Init:** resolve workspace → ensure dirs → open/create `flow.db` (migrating the schema) → import legacy `.flow/data` once if the DB is empty → import a legacy `flow.yaml` into the store once and archive it → project the derived index → return.

**Mutation (CLI + UI):** validate → **single DB transaction** (documents + revision) → project the derived index → return read model. No Markdown file is written.

**Export/Import:** `flow export` reads the store and replaces the Markdown tree crash-safely — the new tree is rendered into a temp sibling, the previous tree is moved aside (never deleted), the new tree is activated, and the parked copy is dropped only after activation succeeds, so a crash or a failed activation leaves the previous tree intact and restored. `flow import` reads a Markdown tree into the store with a timestamped source backup and writes it in **one transaction**, so a malformed file or a write failure leaves the database unchanged. These are the only normal read/write paths for `.flow/data`.

**Service/Desktop:** start loopback server on per-workspace port → serve embedded frontend → frontend drives API.

**Execute command:** resolve `id/name` → merge `process env + command.env` → run shell from workspace root.

---

## Graph Operations

### Rename & reparent (same backend path)

`PATCH /api/graphs/<path>` with `{ name: "<new-full-path>" }` → `workspace.RenameGraph`:

1. Validate source/target.
2. Update the stored `graph` and `path` columns of every document in the graph (including sub-graphs); an on-disk graph directory, when one exists, is renamed for export-tree consistency, while every attachment row under it is repathed so it keeps matching its document.
3. `planGraphReferenceRewriteWrites` diffs old vs new breadcrumbs and rewrites stale `[[Breadcrumb > Path]]` in every workspace doc.
4. Remap graph directory colors.
5. Refresh the derived index from the store.

*Safety:* `NodeLink` by ID and `[[doc-id]]` never break; `[[Title]]` may need disambiguation after scope changes.

### Drag-and-drop (frontend)

Sidebar **Content** tree: dragged row = `DraggedTreeFile | DraggedGraph`. Drop onto a graph → nests (e.g., `projects/backend` → `arch/backend`); drop onto Content root → flattens. On drop, calls `PATCH /api/graphs/<path>` with the new path. The outgoing-links constraint for single-document moves does not apply.

---

## Presentation Mode

Full-screen slide mode for the graph (`p` on canvas or toolbar Play → dimmed backdrop, one node/slide).

| Aspect | How it works |
|---|---|
| **Rendering** | Title + rendered markdown (command shows `run`), type/status badges, slide counter (`history.length+1`), footer child chips (`→`). Body lazy-loaded from `GET /api/documents/:id`. |
| **Ordering** | `buildOrderedPresentationGraph`: hard-link children topmost-first by canvas `y` then title; reference children by `[[id]]`/`[[title]]` mention offset (falls back to payload order until body loads). |
| **State** | `presentationReducer` (pure, tested): `active`, `currentId`, `candidates` (ordered successors), `highlightIndex`, `history` (counter only). Helpers: `candidatesFor`, `inboundParentsOrdered`. |
| **Keys** | `→` drill into highlighted child (`followHighlighted`), `←` back to primary parent (`goBack`, restores highlight for re-entry), `↑/↓` walk siblings (`previousSibling`/`nextSibling` via parent's children), `Enter` open in editor, `Esc` exit & re-select. No-ops when no children/parent/siblings. |
| **UI** | `PresentationOverlay.tsx` footer hints `← back · → drill in · ↑↓ siblings · enter open · esc exit`, chips `aria-label="Child nodes; press right to drill in"`. `MiddleContent.tsx` wires `presentation.run` to `onBack`/`onFollow`/`onRotate` (hidden `presentation-rotate-*` buttons for tests). |
| **Edge cases** | `graphUpdated` refreshes candidates, recovers from deletion via history or exits. Cycles handled via history stack. |

> `rotateHighlight` (cycle among direct children) stays as a reducer case for programmatic use but is **not** bound to `↑↓` anymore — `↑↓` now walks siblings.

---

## Editor Interaction & Thread UI

### Sidebar Index

Left sidebar doubles as TOC: default is **Content** tree. The **Show index** button lives in the sidebar footer for an open document, so it has a stable slot at the bottom of the pane and does not shift the tree; the Home surface has no footer entry and opens its TOC by re-selecting the Home row. Re-selecting the active Home or document row also opens that surface's TOC (via `generateTOC` + `handleTOCNavigate` + scroll-target state). The view names itself in the pane rather than in its header row: the back arrow sits alone on the header row and carries the **To contents** accessible label plus its tooltip, and the pane title **Index** is centred across the sidebar below it (the surface title is already in the header above). The arrow is the only clickable part; it restores the tree without closing the editor, and stays while the **Index** label hides when the sidebar is collapsed. `Ctrl/Cmd + Shift + \` triggers the same return from anywhere while the TOC is showing (the plain `Ctrl/Cmd + \` sidebar toggle ignores Shift so the two never collide). Empty docs show `No headings yet.` Center/right panes have no TOC chrome.

### Slash commands

Typing `/` at the start of an empty block opens `SlashMenu` (`components/editor/blocktools/SlashMenu.ts`), a DOM overlay attached to the Editor.js holder like `ReferenceAutocomplete`. It filters as the writer types (`/table`, `/h2`, `/date`) and is driven by arrow keys + Enter; Escape or a click elsewhere dismisses it. In a block that already has text, `/` still opens the menu but offers only the calendar commands; they insert their entry link at the saved caret position, so a date can sit between words without replacing the block text. The menu offers every block the per-block `+` toolbox can add — Text, Heading 1–3, bullet/ordered list, checklist, toggle list, quote, table, divider, code, math, mermaid diagram, excalidraw drawing, image, attachment, PDF, command — plus the calendar entries. Rows are grouped under section headings (Basic blocks, Lists, Media & embeds, Diagrams, Calendar): a typed query drops the sections it has no match in, and a query that starts one of a section's words (`/dia`, `/media`, `/lists`) offers that whole section, so the writer need not know a block's name to find it. It opens at the start of any empty editable block, a paragraph or a list item's text, so `/` works inside bullet, ordered, checklist and toggle items at any nesting depth; a list command keeps the item's `depth`, and an image stays in that item's own block — the picture is written into the item's `content` as an inline `<img>` (with a trailing `<br>` for the caret), so the marker, the item and the picture remain one block (`insertListItemImage`). Any other block (table, diagram, PDF, code) cannot live inside an item's text: it becomes a child of the item, one `flowIndent` level more than the item, so it sits under the item one step right of its text (`replaceEmptyBlockWith`). An inserted block with no caret (image, divider) is selected through `BlockCaretNavigation.focusBlock`, so Tab indents it and Backspace removes it before the first click. The list is height-capped and scrolls, and a scroll inside it never dismisses it (only the page moving behind it does), so the rows below the fold are reachable; arrow navigation keeps the highlighted row in view. A block command is carried out by the host (`onInsertBlock` / `onInsertImage`), which inserts the block at the empty block's index and removes that block — the codec's tools each have their own conversion config, so a replace beats a generic convert. Date commands write an explicit entry link, `[2026-12-05 18:30](#flow-date?date=2026-12-05&time=18%3A30&entry=1)`: only these links become calendar entries (`lib/dateEntries` reads the marker links, so a date in prose or a `## YYYY-MM-DD` heading is content, not an entry), and `entry=1` is what the stylesheet keys the chip background on. Entries render as chips in the editor and every preview, and clicking one opens the calendar for that day. **Pick date…** opens the editor's calendar dialog, which pairs the chosen day with an editable `HH:mm` field (empty inserts a date-only entry) and inserts the pair into the block that asked for it. The picker fetches the workspace calendar documents when it opens and marks days that already carry an entry, using the Calendar pane's `rdp-day-has-entry` style. Its month is controlled: an opening starts on today, and when this month has no entries but the workspace does, it moves to the nearest entry's month (upcoming first, otherwise the most recent) and selects that day, so `Insert` always writes what is on screen. A day or month the writer has already chosen is never overridden by the slower entry fetch. `lib/dateEntries.findAllDateMentions` then lists only blocks carrying such a link in the right-rail calendar; prose dates never appear there, and the calendar document list is refreshed after every document/home save.

### Info and backlinks

The right-rail **Info** tab (`components/RightRailInfoPanel.tsx`) is a read-only context panel for the selected document. It reuses `DocumentResponse` metadata and the existing outgoing/incoming link details, then loads backlinks from `GET /api/backlinks?id=<id>`. That endpoint calls `index.ReadBacklinksWorkspace`, which reads `soft_references` joined to `documents`; `soft_references` stores resolved inline mentions and declared non-note links. Note-to-note declared links live in the undirected `note_links` table, so the panel merges the endpoint result with the document response's directional `incomingLinks` and de-duplicates by source id. Clicking a backlink opens the source in the right rail; the graph name opens the graph surface. The panel is read-only by design: editing stays in the Document tab.

### Command palette and quick switcher

`components/CommandPalette.tsx` is one overlay with two modes controlled by `App.tsx`: `commands` (`Ctrl/Cmd + K`) and `search` (`Ctrl/Cmd + O`). The App-level listener ignores the bindings while another dialog is open and sets the mode; `CommandPalette` owns query, active-row, and document-search state.

The command mode renders contextual actions assembled in `App.tsx` — quick capture, Home, Inbox, Pinned blocks, workspace search, calendar, graph-scoped note/task creation, Info, and settings — and filters them by label, description, and keywords. The search mode lists non-Inbox graphs from the existing graph-tree response and calls the existing `/api/search` path (debounced, capped at 20) for documents. Graph selection reuses `handleSelectGraph`; document selection opens the center pane through `openDocumentInCenter`, with Home routed to `handleSelectHome`. Both modes support `↑`/`↓`, `Enter`, `Escape`, and click-outside dismissal.

### Inbox and quick capture

The sidebar **Inbox** row sits between Home and Pinned blocks and opens an `inbox` surface rendered by `components/InboxSurface.tsx`. Its rows come from the `inbox` graph's direct files in the existing graph-tree response (`lib/inbox.ts`), so no inbox-specific API or table exists. The graph itself is filtered out of the Content tree to avoid listing the same notes twice.

Quick capture is a global `Ctrl/Cmd + Shift + N` listener in `App.tsx` that opens `components/QuickCaptureDialog.tsx`. Saving posts a normal note through the existing create-document path (HTTP or the Wails `Create`) with `graph: "inbox"`, a timestamped filename and the body as Markdown; the graph is created implicitly by the first document. Opening an Inbox row selects the note for the right-rail editor without changing the center surface, and **File into** reuses the standard document move path.

### Pinned blocks

Every stored block carries durable metadata in its Editor.js tune data: `tunes.flowBlock = { blockId, createdAt }` (`components/editor/blocktools/BlockPinTune.ts`). Editor.js drops its own internal block id from saved output, so tune data is the stable identity channel; the tune also renders the **Pin / Unpin** entry as a native Editor.js popover item (so it inherits the menu's typography and spacing) in the block settings menu. Pinned blocks show a small pin marker in the editor's left gutter at the start of the block; the marker yields to the block toolbar on hover. Fresh blocks get a UUID and an ISO creation time at construction; stored blocks without metadata are backfilled once by schema v8 with `documents.created_at` as their creation time. A detail-only save is scheduled when block metadata is minted so a pin can be validated immediately.

Pins live in the `pinned_blocks(document_id, block_id, pinned_at)` table (schema v8), keyed by document id and the tune's block id; document deletion removes its pins in the same transaction, and the list path prunes pins whose block was edited away. `internal/core/pins.go` resolves each pin against the document's stored block JSON for type, text snippet and creation date, orders rows newest-created first and pages them (20 per page, max 100). HTTP exposes `GET /api/pins?offset=&limit=` and `GET /api/pins?documentId=` (pinned ids for the editor), `POST /api/pins` and `DELETE /api/pins?documentId=&blockId=` (`internal/httpapi/pins.go`).

The sidebar **Pinned blocks** row sits below Inbox and opens a new `pinned` surface rendered by `components/PinnedSurface.tsx`: day-grouped rows (block creation date), block type label, parent document title and graph, Previous/Next pagination and in-place unpin. Clicking a row opens the source document in the center pane and requests a one-shot block reveal through `lib/blockScrollTarget`; the matching editor scrolls to `[data-flow-block-id]` (stamped after each render) and flashes it. Markdown export does not carry tune metadata, so an export/import cycle mints new block identities and orphaned pins are pruned.

### Rich-text navigation (Obsidian-style)

* Hide redundant **Write above/below** on code/Mermaid blocks.
* `ArrowUp`/`ArrowDown` at block boundaries → `NodeSelection` on the diagram; second press moves beyond. At document edges, insert a new paragraph.

### Brand & theme

* Sidebar **Flow** logo = gradient indigo→violet with hover scale; collapsed = glowing `F` monogram; selected editor nodes get primary-outline (`.ProseMirror-selectednode`).
* Pastel, flat, hairline-border look (2026-08-06 refresh) — **canon is `docs/DESIGN.md`** + semantic tokens in `frontend/src/styles/tokens.css` (`:root`/`.dark`).

### Thread loading

Loading thread panels show a pulsing **skeleton** (header + body lines) to avoid CLS.

### Writing surface typography and margins

The writing surface is the Editor.js holder `.flow-editor-content` (`RichTextEditor.tsx`). Every editor typography rule is scoped to that class, so the read-only surfaces (`markdown-body`, `rich-editor-content`) keep their own scales and nothing depends on a surface-specific class.

| Level | Size | Margins (top / bottom) |
|---|---|---|
| `h1` | 1.75rem | 2rem / 0.75rem |
| `h2` | 1.375rem | 1.75rem / 0.5rem |
| `h3` | 1.125rem | 1.5rem / 0.5rem |
| `h4` / `h5` / `h6` | 1rem / 0.9375rem / 0.875rem | 1.25rem / 0.375rem |

Headings inherit the body family at weight 600 with `line-height: 1.2` and `letter-spacing: -0.02em`; the selectors match both `.ce-header` and bare `h1…h6` so a block still sizes correctly when the tool class is absent. Without these rules the holder inherited Tailwind Preflight's `font-size/weight: inherit`, which made every heading level look like a paragraph.

* **Gutters:** from 651px up, `padding-inline: calc(var(--block-controls-lane-left) + 0.25rem) calc(var(--block-controls-gutter-right) + 0.25rem)` — a `3.5rem`+4px left lane holding both block controls, and a `1rem`+4px right gutter. Below Editor.js's own 650px breakpoint those controls move into the text column, so both gutters collapse to `clamp(0.65rem, 1.8vw, 1.15rem)`.
* The actions (`.ce-toolbar__actions`) sit outside `.ce-block__content` as one row (`right: 100%`). It is parked as a `3.5rem` lane in the left margin with the `+` at its start and the drag handle 28px in, both directly left of the text they act on. The handle belongs there because the block-settings menu it opens is anchored to it and extends to the *left*: from a right-hand lane that menu landed on the far left of the pane instead of beside the block. `editor-width-real.spec.ts` asserts the computed padding, both button positions, and that both popovers (block toolbox and block settings) open inside the pane at desktop, minimum-panel, and mobile widths.
* Both markdown codecs cap ATX headings at level 3 (`internal/blockjson`: `MaxHeadingLevel`, frontend `MAX_HEADING_LEVEL`), so h1-h3 are the levels the editor produces and the ones a test can pin; a `#### …` line imports as a verbatim block. The h4-h6 rules exist so block JSON that already carries a deeper level — hand-authored or legacy — still renders at its own size.

### Inline formatting (selection toolbar)

The global inline toolbar is `bold, italic, strike, inlineCode, link, reference, textStyle, highlight, textColor`. Every text block, including `list-item`, inherits it through `inlineToolbar: true` (where `textStyle` reports the block's own style); `header` lists its own subset and repeats the new keys.

* **`textStyle` ("Turn into")** shows the current block's style (¶ / H1 / H2 / H3 / • / “) and converts between paragraph, heading levels 1–3, a bullet `list-item` and a quote through `api.blocks.convert(blockId, type, overrides)`. The block id is read from `api.blocks.getCurrentBlockIndex()` → `getBlockByIndex()` when the menu opens, before the selection collapses; the style itself is read from the rendered tag. Each target tool declares a `conversionConfig`, and `TextStyleInline` passes the saved inline HTML as the target's data field (`text` or a list item's `content`), because Editor.js's sanitizing conversion pass would otherwise unwrap `<mark>` and colour spans. A list item therefore converts as exactly that item; there is no list container to carry to another tool.
* The conversion passes the block's own saved `text` as a data override. Editor.js converts by sanitizing the exported *string* under the target tool's `sanitizeConfig`, and for `paragraph`/`header` that config is keyed by data field (`{ text: {…} }`) rather than by tag name — so without the override every inline tag the sanitizer finds no rule for is unwrapped and the selection's marks are silently lost. Overrides are applied *after* that pass, so passing `text` through unchanged is what carries `<mark>` and colour spans across a block swap.
* **`highlight`** toggles `<mark>` around the selection; a second activation unwraps it. The holder paints the mark with `--flow-highlight-bg` (a per-theme token from the same palette module) because the browser default renders black-on-yellow in both themes.
* **`textColor`** wraps the selection in `<span style="color: var(--flow-ink-<tone>)">`. Picking another tone replaces the previous one (the existing colour span is unwrapped rather than nested) and `Default` removes it. The tones (`red, amber, green, teal, violet, slate`) and their CSS variable names live in one module (`lib/editorInkPalette.ts`) shared by the picker and `styles/tokens.css`, so the stored value and the rendered colour cannot drift.
* **Sanitizer contract:** each inline tool declares `static get sanitize()` (`{ mark: true }`, `{ span: { style: true } }`). Editor.js merges its inline tools' configs into every block tool's `baseSanitizeConfig`, which is what keeps the styling from being stripped on save.
* **Codec contract:** `<mark>…</mark>` and colour `<span>` are the *only* raw inline HTML the markdown codecs emit or accept. `frontend/src/blockEditor/inlineMarkdown.ts` passes an mdast `html` node through and leaves MARK / colour-SPAN untouched; `internal/blockjson/inline.go` mirrors it, and `internal/blockjson/parse.go` stops escaping exactly those two raw-HTML forms (`ast.KindRawHTML` allowlist). Every other tag or attribute keeps the established behaviour — unwrapped when serializing, escaped when parsing — and a `style` declaration other than `color` is dropped at the boundary. An attribute on `<mark>` is dropped rather than making the run literal text (highlight is a boolean mark), and a closing tag passes through only when its opening tag did, so an orphan `</span>` stays visible text instead of becoming a tag the browser would silently drop.
* Previews, PDF export, and presentation already render markdown-it with `html: true` and read the same `--flow-ink-*` tokens, so the editor and the read-only surfaces agree. The PDF export is a standalone document and cannot inherit them, so `buildPrintHtml` embeds the light-theme declarations generated from the palette module.

### List items as blocks

Every bullet, numbered item, checklist item and toggle item is its own Editor.js `list-item` block. There is no list container and no tree: adjacency in the document is the list, and `data.depth` is the nesting level. One tool (`components/editor/blocktools/ListItem.ts`) renders all four markers from `data = { marker, depth, content, checked?, collapsed? }`; the marker palette is `bullet`, `ordered`, `check` and `toggle`. Because each item is a stored block, it carries its own `tunes.flowBlock = { blockId, createdAt }`, so pinning, creation dates and identity are per item rather than per list.

* **Rendering and decoration.** A fixed-width marker slot holds the bullet/number glyph, the checkbox or the disclosure chevron, followed by the item's single `contenteditable` host. `decorateListItems` runs after render and on every change: it numbers ordered runs per depth, applies `depth * 20px` padding, hides every block deeper than a collapsed toggle until the next block at the same or shallower depth, and keeps the chevron's `aria-expanded`/label in sync. The rendered DOM is the live state; `save()` reads the marker, depth, text and checked/collapsed flags back out.

### Block indentation

Lists indent through `depth`, which is structure. Every other block — table, image, Mermaid/Excalidraw, code, math, quote, PDF, attachment, command, paragraph — indents through the global `flowIndent` tune (`components/editor/blocktools/BlockIndentTune.ts`), which stores `tunes.flowIndent = { indent }` clamped to 0–6. Keeping the level in tune data means no tool has to grow an `indent` field (the third-party table and image tools cannot); it rides in `blocks_json` with the rest of the block, and markdown — which cannot indent a block without changing what the block is — carries it on a marker line before it: `<!-- flow-indent: N -->`. Both codecs consume that line on parse and emit it on serialize (`blockEditor/blockIndent.ts`, `internal/blockjson/indent.go`), so a `flow export` → `flow import` round trip keeps the level. List items never emit a marker; their nesting is `depth`. The block settings menu (drag handle) offers **Indent** / **Outdent**, and **Tab / Shift + Tab** does the same for the block under the caret — table cells, image captions, code textareas and every other block included. Only list items keep Tab for their own nesting (and toolbars/popovers outside a block's content column keep their focus handling), since a list item's `depth` is structure rather than an offset. Tab follows the outliner rule instead of a blind one-step move: `nextBlockIndent` gives the block the level under the block above it, so a picture after a top-level item becomes that item's child (level 1), a picture already there keeps its place, and `Shift+Tab` takes one level off. A block's own picture is clicked into the same path: a click on the image (not on its caption, and not on an image inside text) selects the block, so Tab, Shift+Tab, Backspace and the delete button act on it. List items deliberately get no indent rows at all, since their `depth` already indents them and a second offset would misalign the marker column. The level renders as `--flow-block-indent` on the block's content column, in the list's own nesting rhythm — `20px` per level plus the list marker column (`1.2rem` slot + `0.45rem` gap) — so a block nested under an item starts on the same column as that item's text and reads as part of the list rather than a line of its own (`NESTING_INDENT_PX`, `NESTING_MARKER_REM` in `blockEditor/blockIndent.ts`). The block shifts right inside the reading measure instead of being re-widthed, `stampBlockIndents` reapplies every stored level after each render pass, and `save()` reads the level back off the rendered column so a Tab change persists without opening the menu. A block inserted from `/` inside a list item gets its level after the tool renders: `nestInsertedBlock` waits for the `flowIndent` tune to wrap the content column, then writes the level and asks for a change, because writing it during `blocks.insert` was overwritten by the tune's own flush render. `documentBlocksContentKey` ignores only the `flowBlock` identity tune, so an indent change still counts as a content edit and schedules a save.

An image's caption is **optional**: `editorTools` sets `features: { caption: 'optional' }`, so a new image (and an image in a list) renders no caption row, while an image that already carries a caption still shows it and can hide it from the settings menu. Image blocks are resizable on top of that: the `image` tool opts into the `flowImageSize` tune (`components/editor/blocktools/ImageResizeTune.ts`) and names the global tunes beside it (`tunes: ['flowImageSize', 'flowIndent', 'flowBlock']`) — an explicit `tunes` list replaces the global set for that tool, so without `flowIndent` a nested image drew its level but never saved it — which stores `tunes.flowImageSize = { width }` as a percentage of the image column (`0` = natural size, otherwise 15–100). A corner grip on the image drags the width (← / → adjust it by 5 points from the keyboard) and the block settings menu offers **Reset image size** while the image is resized. The same menu always carries the alignment radio group — **Align left**, **Align center**, **Full width** — which sets the media element's margins (`left`, centered, or full-bleed at 100%). Width is written into the media element as an inline style, so it wins over the image tool's own stretched/background size classes; dragging away from full width returns the image to centered resizing. Because markdown's `![…](…)` has neither width nor alignment, both codecs carry them on marker lines before the image — `<!-- flow-image-width: N -->` and `<!-- flow-image-align: center|full -->` (`blockEditor/imageWidth.ts`, `internal/blockjson/imagewidth.go`, `imagealign.go`) — consumed on parse, so `flow export` → `flow import` keeps the layout alongside the block's indent marker. Natural size and `left` write no marker. A picture inside a list item's **own text** (the `/` image that stays in the item's block) has no block and no tune, so it resizes through a grip of its own (`components/editor/blocktools/inlineImageResize.ts`): the grip appears on the picture's bottom-right corner while the pointer is over it, drags the width (← / → by 5 points, double-click returns it to its own size), and lives in the block's content column so it never enters the editable HTML. The width is an inline `style` on the `<img>` (15–100% of the item's text column), which the item's `input` handler reads back into its content, so it rides in `blocks_json`; `ListItem.sanitize` keeps `style` on a picture. Markdown keeps it as raw inline HTML — `![alt](url)` has no width — `<img src="/a.png" alt="pic" style="width: 40%">`, which both codecs accept only in that exact shape and pass through unchanged; a picture that was never resized keeps the `![alt](url)` form. The picture renders `inline-block`, not `block`: text before a block-level picture inside editable content has no caret position, so typing in front of it landed behind it. A pointerdown on the picture then places the caret itself (`placeCaretBeside`) — left half in front, right half behind — because the browser otherwise left the caret at the end of the item.
* **Keyboard model.** `Enter` splits at the caret: the text after it becomes a new sibling block, and when text moves to the next line the item's whole subtree moves with it — the sibling is inserted after the subtree, then moved in front of it, so the split-off line keeps the children. `Enter` at the very end of a line moves no text, so the children stay on the item and the new sibling lands after them. `Enter` on an empty item continues the list with a sibling at the same depth (the same nested hierarchy). `Tab` / `Shift+Tab` change the current item's depth together with all immediately following deeper items, so a subtree moves as one. `Shift+Tab` on a top-level item has no parent to leave, so the line itself leaves the list: it becomes a paragraph where it stands (an empty line becomes an empty paragraph) and the caret stays on that line, below the list section rather than up in the text above it. `Backspace` at the start of an item outdents it, merges it into the previous sibling item, or — when no list item is above — replaces a filled item with a paragraph (keeping its text) or removes an empty one.
* **Nesting is not list-only.** `blockNestingDepth` reads a list item's `depth` and every other block's `flowIndent` level, so an indented image, table or diagram is a descendant of the item above it: it moves with the subtree on `Tab` / `Shift+Tab`, hides under a collapsed toggle, and does not restart ordered numbering. A block at level 0 still ends the list run.
  * **Caret travel.** `BlockCaretNavigation` (`components/editor/blocktools/blockCaretNavigation.ts`) makes the blocks that hold no text reachable from the keyboard: `ArrowDown` at the last line moves to the start of the block below and `ArrowUp` at the first line to the end of the block above, and a block with no editable content is selected (`flow-block-selected`, focused with `tabindex="-1"`). Editor.js keeps the arrows in text blocks; the module only steps in when the neighbour has no caret of its own. A selected media block carries a blinking caret line in front of it, because a typed character is a real edit: it opens a paragraph above the block and puts that character in it, so text is possible on both sides of an image. `Backspace` / `Delete` on the selected block removes it; so does `Backspace` at the start of the line under it, the way a text caret deletes the character before it; and the selected block shows a delete button for the mouse.
* **Markdown codec.** `internal/blockjson` and `frontend/src/blockEditor/markdownCodec.ts` parse a list into one `list-item` block per node (depth-first) and serialize adjacent items back into Markdown, preserving nesting with indentation, numbering ordered runs and emitting `[ ]`/`[x]` for checklists and `▾`/`▸` for toggles. The marker is decided per item, because a Markdown list merged across blank lines can mix bullets, tasks and toggles. Schema v9 splits every stored legacy `nested-list`, `checklist` and `toggle-list` tree in documents and revisions into these blocks, keeping the first split item's legacy block id/tune so existing pins follow it. The legacy tools and `@editorjs/nested-list` are no longer registered or installed.
* **Limits.** Selection and inline formatting stay inside one item's editing host; a drag cannot format several items at once. Dragging a block moves that one item; its deeper followers stay where they are.

### PDF reader

The `pdf` block is a reader, not an embed. It stores the file it shows plus the reader's own state — `{ url, name, zoom?, height?, highlights? }` — and draws the pages itself with pdf.js (`pdfjs-dist`), because the browser's PDF plugin owns its surface: its zoom cannot be read, its box cannot be resized, and its text cannot be reached. Markdown still maps a paragraph holding only a PDF link to this block, so an existing note full of asset links renders as a reader.

* **Lazy three ways.** The header card (name, page and highlight counts, **Read here**, **Open in panel**, **Download**) always renders. **Open in panel** mounts the same reader in the thread panel, so text selection and highlighting work there too; panel highlights stay in memory for the app session. pdf.js and the file load only when the reader expands, and a page draws only when it comes near the reader's viewport (`IntersectionObserver` with a 600px margin). A document that names twenty PDFs downloads neither the engine nor the files.
* **Choosing a file.** An empty block says *Drop a PDF here, or* **Choose a PDF**. The real `input[type=file]` is hidden behind that button, because the browser's raw *Choose File / No file chosen* control reads as text and gave no clue that a file could be picked. A file dropped on the block goes the same way, with `stopPropagation` so the editor's own drop handler does not make a second block. While the file uploads the block shows its name; a failure says so and leaves the block empty; a success opens the reader, so the writer sees the result. The attachment block gets its upload control from the attaches tool, which draws *Select file to upload* only when its data holds no file — so an empty attachment must keep the empty data shape (`{ title: '', file: {} }`) rather than strings it normalises from a URL.
* **Zoom and height are block data.** The zoom group offers `−`, `+` (25 points) and **Fit**; the label shows the percentage or `Fit` while the page fits the column (`zoom: 0`). A grip on the block's bottom edge drags the reader height (240–1200px; default 520), and ↑ / ↓ on the focused grip moves it too. Both are stored, so they come back on reload; `save()` clamps them and leaves the default out.
* **Text layer and selection.** Each page is a `<canvas>` at `devicePixelRatio × scale` under a pdf.js `TextLayer`. The invisible text needs three rules the page stylesheet must supply (a font size from `--text-scale-factor` × `--font-height`, a `transform: rotate() scaleX() scale()` from `--rotate`, `--scale-x` and `--min-font-size-inv`, and the `--total-scale-factor` those read), and the reader sets `--total-scale-factor` to the current scale. Without them the text keeps its unscaled width, so a selection's rectangles were narrower than the words they covered. The reader also sets `--min-font-size: 1` after constructing the `TextLayer`: WebKitGTK can measure pdf.js's 1px font probe as 0, which collapses every span to 0×0 and leaves nothing to select.
* **Highlights are page fractions.** Selecting text shows a small bar with three colours (amber, green, blue) and **Add comment**. A selection becomes one highlight per page it touches: `{ id, page, color, rects: [{ x, y, w, h }], text, note? }` with every rect a fraction of the page box (0–1, one rect per selected line), so a highlight stays on its words at any zoom or window size. The add-comment, save, delete, note-jump, zoom, and header reader/panel/download actions are icon buttons with `title` and `aria-label` labels. **Add comment** makes an amber highlight and opens its comment field. Clicking a highlight opens a popover with a **Comment** field (saved on blur, the save icon, or Escape) and a delete icon. The reader shows the block's highlights and comments in a list above the pages; each row has a jump icon that scrolls its page into view and flashes the highlight. Read-only documents show all of it and accept no edits.
* **Pointer ownership.** The reader's pages are a text surface, so its root carries `data-flow-own-pointer="true"`: `BlockCaretNavigation` leaves such a pointerdown alone instead of selecting the block, which focused the block and cancelled the selection the writer was making. A highlight layer above the text layer takes the clicks on highlighted words; the rest of the text stays selectable.
* **Controls keep their clicks.** `BlockCaretNavigation` also leaves a pointerdown on a `button`, link, `input`, `select` or `textarea` alone when the block has no editable text. Selecting the block there moved focus to the block and could scroll the pane between pointerdown and click, so the click landed on the block: the first press of **Run** on a command block below an expanded reader did nothing.
* **Markdown.** The reader still exports `[name](/api/files?path=…)`; everything that differs from the default travels on one marker line before it, like the image width and indent markers:

  ```
  <!-- flow-pdf: {"height":640,"highlights":[{"color":"green","id":"a1","page":2,"rects":[{"h":0.02,"w":0.3,"x":0.1,"y":0.2}],"text":"words"}],"zoom":125} -->
  [report.pdf](/api/files?path=report.pdf)
  ```

  Both codecs consume the line on parse and emit it on serialize (`blockEditor/pdfAnnotations.ts`, `internal/blockjson/pdfannotations.go`), so `flow export` → `flow import` keeps zoom, height, highlights and notes. Keys are written in alphabetical order on both sides (Go marshals maps sorted), so the two codecs produce the same bytes for the same block. A block with default zoom, default height and no highlights writes no marker.
* **Limits.** A scanned PDF has no text layer, so it zooms and resizes but cannot be highlighted (OCR is out of scope). The reader never writes into the `.pdf` file, so its highlights stay inside Flow. A broken file shows an error card with **Open in panel** and **Download**, and the block keeps its data. Pages drop off-screen canvases only when the block is re-laid out (zoom change); annotations stay in the data because they are fractions, not pixels.

---

## Architectural Invariants

> Must always hold — break one, break Flow.

* ✅ `.flow/flow.db` is **always** canonical; nothing else holds durable content. A legacy `.flow/config/flow.db` is relocated to that path on first open, never treated as a second source of truth.
* ✅ The normal path never reads `.flow/data`; Markdown is written only by `flow export` / pre-upgrade snapshots and read only by `flow import`.
* ✅ `flow.index` is a derived cache projected from `flow.db`; it is always reproducible from the DB, is never built from Markdown files, and holds no user state (configuration and layout live in the store).
* ✅ `internal/index` production code cannot read documents from disk: the Markdown-scanning rebuild was removed, and a guard test fails if any production file in the package parses Markdown or opens a file.
* ✅ Workspace configuration is canonical in `flow.db` — no `flow.yaml` exists; a legacy file is imported once on first open and archived under `backups/`, it is never a runtime read path.
* ✅ Every mutation is one DB transaction and appends a `document_revisions` snapshot; a failed write cannot leave partial content.
* ✅ Revision history is bounded: every revision append prunes to the newest `DefaultRevisionRetention` (50) snapshots for that document, and `PruneRevisions` applies the same cap database-wide. The newest revision is always kept.
* ✅ Import is all-or-nothing (one transaction, files parsed before the store is touched) and export replacement never deletes the previous tree before the new one is live.
* ✅ `flow import --prune` deletes only what it proved stored: Markdown by id read-back, assets by byte-for-byte read-back, and only after a mandatory backup. `.flow/data` can therefore hold no content while `flow export` and the workspace/graph archives still emit every document and every inlined asset.
* ✅ Every uploaded asset's bytes are inlined in its `attachments` row and the upload writes no file; `GET /api/files` serves from the store (with a disk fallback for legacy rows). Deleting a document removes its rows and any files they name — uploads never leave untracked files and deletes never leave orphaned ones.
* ✅ A version upgrade or risky migration writes a rollback snapshot under `.flow/config/backups/` before mutating — including for an explicit `--store` database, which resolves the same guard before the store is opened. The snapshot is transient and is discarded once that store opens successfully. The recorded version is canonical in the store (`workspace_state`) and is read without migrating it.
* ✅ A snapshot is only abandoned when its database copy could not be taken; a failed markdown export leaves the usable database copy in place and explains itself in the manifest. It outlives a successful upgrade only when the migration itself failed.
* ✅ Local and Global modes are deterministic (same schema/behavior).
* ✅ The derived index is auxiliary (non-canonical); layout and appearance state are canonical in the store, not in the index.

---

## Development Workflow & Agent Skills

Flow eats its own dog food: work is tracked as task/note documents in the canonical `flow.db` store (exported as Markdown under `.flow/data/content`).

**Single skill, embedded in the binary:**

```text
packaging/skills/flow/SKILL.md  — record-keeping + stages (design, plan, implement, fix, refactor, test, review, commit) + graph engineering
skillcontent.go embeds packaging/skills/ → flow skill list / flow skill content
```

| Command | Effect |
|---|---|
| `flow skill list` | list embedded skills |
| `flow skill content` | print merged skill (default) |
| `flow skill init` | write to `~/.agents/skills/` |
| `flow skill init --project` | write to `./.agents/skills/` (alias `--local`) |

* `--force` overwrites, `--skill <name>` restricts, `--mode dev|note|pm` (repeatable, any `dev` → full skill). Workspace `AGENTS.md` Flow section is marker-managed.

**Stage routing (`AGENTS.md`):** Design → `2.1`, Plan → `2.2`, Implement → `2.3`, Fix → `2.4`, Refactor → `2.5`, Test → `2.6`, Review → `2.7`, Commit → `2.8`, Graph ops → `3`. Record naming: `YYYYMMDD-NNN-<type>-<title>` with `depends-on` links.

---

## Quality Strategy

* Go: `go test ./internal/... ./cmd/flow` (store/blockjson/markdown/index/graph/workspace/config).
* Frontend: Vitest component tests + Playwright visual regression.
* API & CLI: handler/server tests, command behavior tests.

Canonical vs projection correctness are tested in isolation.

---

## Related Documents

* `docs/DESIGN.md` — pastel styling canon
* `docs/build.md` — build from source & release binaries
* `docs/reference.md` — workspace/layout/CLI reference
* `docs/release.md` — tagging & publishing checklist
* `docs/skill.md` — what the embedded agent skill contains, how it is installed, and the research behind graph engineering
* `README.md` · `AGENTS.md` · `packaging/skills/flow/SKILL.md`
