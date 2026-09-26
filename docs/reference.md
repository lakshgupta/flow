# Reference

This document keeps the detailed workspace, storage, and development reference material that does not need to live in the top-level README.

## Design Documentation

- UI design and styling guidance is documented in [docs/DESIGN.md](DESIGN.md).
- Use [docs/DESIGN.md](DESIGN.md) as the canonical reference when designing or updating UI.

## Workspace Layout

- `.flow/data/home.md` — workspace home document
- `.flow/data/content/<graph>/` — graph-backed documents; canonical roots are `design/` and `development/`
- `external/jira/<PROJECT>/` — read-only mirrored Jira tickets created by `flow sync jira`; never edited by hand, deleted-in-source issues get an `archived-source` tag instead of removal
- `.flow/config/flow.db` — canonical workspace configuration, including the GUI port/panel widths/appearance, graph directory colors and canvas flags, command timeout, and `integrations.jira` (`host`, `projects`). Configure it with `flow configure` or the settings UI; there is no `flow.yaml` (a legacy one is imported once on first open and archived under `.flow/config/backups/`). Tracker credentials are read from `.flow/config/credentials` or environment variables only.

`flow init` creates this baseline workspace structure:

```text
.flow/
  config/
    flow.db
    flow.index
    gui-server.json
  data/
    home.md
    content/
      design/
        YYYYMMDD-NNN-<type>-<title>/
          <document>.md
      development/
        YYYYMMDD-NNN-<type>-<title>/
          <document>.md
```

Layout rules:

- Home is always stored at `.flow/data/home.md` and is not part of the graph tree.
- Graph documents live directly inside their graph directory under `.flow/data/content/`.
- Record keeping should use only two top-level graph directories under `.flow/data/content/`: `design/` and `development/`.
- Sub-graph naming is mandatory: `YYYYMMDD-NNN-<type>-<title>`.
- Design records live under `design/YYYYMMDD-NNN-<type>-<title>/...`.
- Planning and implementation records live under `development/YYYYMMDD-NNN-<type>-<title>/...`.
- `NNN` is the zero-padded incremental count of directories created on that `YYYYMMDD` date.
- Frontmatter `type` determines whether a document is a note, a task, or a command.
- Filesystem location is authoritative for graph membership when it disagrees with frontmatter `graph`.
- `flow init` creates `.flow/data/home.md` and stores default GUI panel width ratios in `flow.db` when no configuration has been written yet.
- Creating a graph path silently creates missing parent directories, but graphs appear in the visible tree only after their subtree contains canonical Markdown content.
- Graph counts shown by the GUI are derived counts in the format `3 direct / 11 total`.

## Browser GUI Details

`flow service` opens a desktop-oriented three-panel workspace in the browser.

- The left rail contains search, Home, and the visible graph tree.
- Search returns a mixed list with explicit type labels such as `Home`, `Note`, `Task`, and `Command`.
- The middle panel shows Home by default and switches to the selected graph canvas when you choose a graph.
- Switching to a different workspace (including from the global workspace selector) resets the middle panel to Home for that workspace and refreshes the index before loading tree/canvas data, so on-disk graph and node changes are reflected.
- While a workspace switch is in flight, the bottom of the left sidebar shows `Loading workspace...` until the refreshed workspace snapshot is applied.
- The right panel opens as the contextual editor for the selected document.
- The left and right split bars are draggable, and their width ratios persist in `.flow/config/flow.db`.
- The settings dialog includes an export action to download the entire current workspace data as a zip archive.
- The settings dialog includes a dedicated `Workspaces` section for viewing and de-registering tracked local workspaces.
- The settings dialog includes an `About` section that shows Flow version, license, and copyright information.

Graph canvas behavior:

- Home is never rendered as a graph canvas.
- Selecting a graph opens an infinite canvas for that graph scope.
- Notes, tasks, and commands share the same canvas card structure and are differentiated by type color and label.
- Single click selects a node and highlights directly connected edges only.
- Double click opens the right-side document editor without recentering or zooming the canvas.
- Dragging moves nodes freely; persistence happens on drag end.
- Dragged positions are stored as derived GUI state in `.flow/config/flow.index`, not in canonical Markdown.
- If a node has no saved position, Flow seeds placement from graph relationships using layered columns derived from incoming and downstream links.
- Cycles use a stable pseudo-topological fallback based on creation time so unsaved layouts stay predictable.
- Graph rows in the content tree include a menu action to download that graph directory as a zip archive.

Editing behavior:

- Home, notes, tasks, and commands all support a shared optional `description` field.
- `description` is shown in the Home surface, the right-side document panel, and search results.
- The browser editor is WYSIWYG for Home bodies and graph document bodies.
- Typing `/` opens the slash-command menu for supported block actions.
- Selecting text opens a floating toolbar for inline formatting such as bold, italic, links, and highlight.
- Highlight is persisted as inline HTML `<mark>` inside the canonical Markdown body.
- Rendered markdown views include fold/unfold toggles for nested list branches.

## Markdown Frontmatter

Flow stores Home, notes, tasks, and commands as Markdown files with YAML frontmatter.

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
- `run`: required shell command string executed from the workspace root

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

The graph tree is derived from canonical files under `.flow/data/content` rather than from a separate graph registry.

- A document stored at `.flow/data/content/development/parser/build.md` belongs to the `development/parser` graph even if its frontmatter says otherwise.
- Parent graph nodes such as `design` and `development` remain visible when descendants contain content, even if the parent directory has no direct Markdown files.
- Empty graphs are omitted from visible graph trees in the CLI and GUI.
- Home is a separate top-level surface and is excluded from graph counts.

## CLI Command Reference

Core commands:

- `flow`
  - Runs standard CLI behavior.
- `flow init`
  - Initializes local workspace files and folders. After setup, interactive terminals are offered one-time agent-skill installation (`.agents/skills/` + managed `AGENTS.md` section, with optional workspace-mode selection); non-interactive runs print a `flow skill init --local` hint instead.
- `flow configure [options]`
  - Writes workspace settings to `flow.db`. Options: `--gui-port <port>`, `--appearance <system|light|dark>`, `--panel-left-ratio <0..1>`, `--panel-right-ratio <0..1>`, `--command-timeout <duration>`, `--graph-color <graph>=<color>` (repeatable; an empty color clears it), `--graph-canvas <graph>=<on|off>` (repeatable; `off` clears it), `--jira-host <url>`, and `--jira-project <key>` (repeatable). Graph-scoped flags require the graph to exist, and panel ratios must stay below `0.9` combined.
  - With no options it prints the current configuration (port, appearance, panel ratios, command timeout, graph colors, and canvas flags) instead of changing anything.
- `flow -g configure --workspace <absolute-path> [options]`
  - Configures the global workspace location and, with any setting option, the global workspace settings. With only `--workspace` it just registers the locator; with no options at all it prints the global workspace configuration.
- `flow service`
  - Starts the service and opens the browser.
- `flow service stop`
  - Stops a running service.
- `flow desktop`
  - Opens the desktop app window.
- `flow desktop stop`
  - Closes the desktop app window.
- `flow create <note|task|command> ...`
  - Creates documents (requires `--file --graph`; command also requires `--name --run`). IDs are auto-derived as `<graph>/<file>`.
- `flow update --path <relative-path> ...`
  - Updates document fields by path.
- `flow delete --path <relative-path>`
  - Deletes a document by path.
- `flow skill list`
  - Lists the skills embedded in the binary.
- `flow skill content [--skill <name>]`
  - Prints an embedded skill (default: the record-keeping skill, alias `record-keeping`), using `design/YYYYMMDD-NNN-<type>-<title>` and `development/YYYYMMDD-NNN-<type>-<title>` record keeping conventions.
- `flow skill init [--project] [--local] [--force] [--quiet] [--skill <name>] [--mode <name>]...`
  - Writes embedded skills to the global agent skills directory `~/.agents/skills/` (default) or the current workspace's `.agents/skills/` with `--project` (or its alias `--local`); `--skill` restricts to a single skill; existing files are skipped unless `--force`. Local installs also create or update a marker-managed Flow section in the workspace `AGENTS.md`: if the file already has non-Flow content and stdin is a terminal, you choose to rewrite, append, print only, or exit (non-interactive runs append). `--mode` composes the flow skill for one or more workspace modes (`dev`, `note`, `pm`; default `dev`, repeatable — e.g. `--mode note --mode pm` combines them; any selection containing `dev` yields the full skill) — `note` relaxes sub-graph naming for free-form notebooks, `pm` adds read-only discipline for synced external nodes.
- `flow roadmap [--graph <slug>] [--next] [--claim] [--session <token>] [--stale-hours <n>] [--json]`
  - Roadmap summary across development graphs: per-feature progress and readiness gaps, plus the next-ready queue ordered by dependency layer. `--next` prints a full execution packet for the next ready task; `--claim` atomically claims it (status `Running`, session stamped); stale claims surface resume/revert/handoff options instead of blocking.
- `flow search [--limit <n>] [--graph <graph>] [--feature <feature>] [--type <note|task|command>] [--tag <tag>] [--title <text>] [--description <text>] [--content <text>] [--compact] [query]`
  - Indexed search with field filters and optional compact ID-only output.
- `flow run <command-id-or-short-name>`
  - Executes a command document.

Node subcommands:

- `flow node read --id <node-id> [--graph <graph>] [--format json|markdown]`
  - Reads one node view (includes body and linked edge info).
- `flow node content --id <node-id> [--graph <graph>] [--line-start <n>] [--line-end <n>] [--format text|json]`
  - Reads full body content or a specific line range.
- `flow node list [--graph <graph>] [--feature <feature>] [--tag <tag>]... [--status <Ready|Running|Done|Success|Failed|Interrupted>] [--limit <n>] [--compact] [--format json|markdown]`
  - Lists nodes using graph/feature/tag/status filters; requires `--graph` or at least one filter.
- `flow node edges --id <node-id> [--graph <graph>] [--format json|markdown]`
  - Lists edges touching a node.
- `flow node neighbors --id <node-id> [--graph <graph>] [--format json|markdown]`
  - Lists neighbor nodes around a node.
- `flow node update --id <node-id> ...`
  - Updates one node by ID (supports `--title --description --body --status --tag --reference --name --env --run`).
- `flow node connect --from <node-id> --to <node-id> --graph <graph> [--context <text>] [--relationship <tag>]...`
  - Creates a directed node link with optional context and relationship tags.
- `flow node disconnect --from <node-id> --to <node-id> --graph <graph>`
  - Removes a directed node link.

Global mode is supported by prefixing commands with `-g`, for example `flow -g init` and `flow -g service`.

Agent-oriented usage patterns:

- Use compact output for planning loops and ID collection:
  - `flow node list --feature development --status Ready --compact`
  - `flow search --tag planning --type task --compact`
- Pull only the lines needed for edit context:
  - `flow node content --id task-1 --line-start 80 --line-end 120`
- Use field filters before opening full node views:
  - `flow search --title parser --graph development/parser`
  - `flow search --description migration --feature development`
  - `flow search --content "retry budget" --type note`

## Local Development

Toolchain:

- Go `1.25.0`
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
go test ./internal/config ./internal/workspace ./internal/markdown ./internal/graph ./internal/execution ./internal/index ./internal/httpapi ./cmd/flow
```

The frontend build emits bundled assets into `internal/httpapi/static/`, and the Go binary embeds those assets for `flow service`.
These emitted files are generated each build and are not meant to be committed.
Plain `go build` uses the project version from `internal/buildinfo/VERSION` as-is.
Frontend builds sync `frontend/package.json` and `frontend/package-lock.json` from that same version via `scripts/sync-frontend-version.sh`, and release builds reuse the same source when stamping the CLI binary.
