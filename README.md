# Flow

Capture. Connect. Complete.

Flow is a local-first workspace for notes, tasks, and execution commands.

You can use Flow as:

- a personal or team note-taking application for engineering context,
- a project planning board built from linked notes and tasks,
- a command runner linked to your work graph,
- a browser or desktop UI over the same local workspace.

Your records live in `.flow/flow.db` inside the repository — one SQLite file you can commit, back up, and carry with your code. `flow export` writes a plain Markdown mirror whenever you want one.

## Why Flow

Most planning tools split your work across docs, issue trackers, and scripts.
Flow keeps these in one local system:

- notes for context and decisions,
- tasks for execution state,
- commands for repeatable operations,
- links between nodes for traceability.

Everything stays in your repository: the canonical database is a single file next to your code, and the Markdown export gives you plain text on demand.

## 60-Second Start

Flow needs a configured global workspace before it can initialize a project workspace (one time):

```bash
flow -g configure --workspace ~/flow-workspace
flow -g init
```

Then, in your project root:

```bash
# 1) Initialize the local workspace
flow init

# 2) Add one note and one task
flow create note --file overview --graph design/20260502-001-NOTE-example --title "Feature overview"
flow create task --file implement --graph development/20260502-001-FEAT-example --title "Implement feature" --status Ready

# 3) Open the web service in the browser
flow service
```

`flow init` also registers the project with the global workspace, so it appears in the global GUI's workspace switcher.

## Core Concepts

- Graph: A directory path that groups related nodes (for example `development/20260502-001-FEAT-example`). Document paths are rooted at `.flow/data/content/<graph>/`.
- Node: A `note`, `task`, or `command` document.
- ID: Derived as `<graph>/<file>`.
- Edge: A link between two nodes (`flow node connect ...`).

Recommended convention:

- Keep design notes in `design/YYYYMMDD-NNN-<type>-<title>`.
- Keep plan/implementation tasks in `development/YYYYMMDD-NNN-<type>-<title>`.

## Where Flow Stores Your Work

| Path | Role |
| --- | --- |
| `.flow/flow.db` | Canonical workspace database: every note, task, command, link, revision, and workspace setting. Commit this. |
| `.flow/config/flow.index` | Derived SQLite cache for search, graph views, and canvas positions. Rebuilt from `flow.db`; never edit or commit it. |
| `.flow/data/` | Default source for `flow import`. Markdown snapshots land wherever `flow export --out <dir>` writes them. Export output, not the live record. |
| `.flow/config/credentials` | Per-workspace tracker tokens and emails. Never commit. |
| `.flow/config/backups/` | Transient pre-upgrade rollback snapshots. Removed as soon as the upgrade opens the store successfully; kept only when a migration fails. |

Document bodies are stored as Editor.js block JSON, which is why the web and desktop editors round-trip rich content exactly. Markdown is the interchange and export format, not the write path.

`flow init` writes `.flow/.gitignore` for the generated and private paths:

```text
config/flow.index
config/flow.index.tmp*
config/gui-server.json
config/desktop-app.json
config/credentials
config/backups/
config/flow.db
logs/
tmp/
flow.db-wal
flow.db-shm
```

`config/flow.db` is the legacy pre-move database path: it stays ignored so a leftover copy from an older workspace is never committed, and Flow moves it to `.flow/flow.db` the first time that workspace opens.

## Use Flow As A Notes App

For note-taking only, you can ignore tasks and commands and just capture structured notes.

```bash
flow create note --file api-notes --graph design/20260502-001-NOTE-api --title "API notes"
flow create note --file decisions --graph design/20260502-001-NOTE-api --title "Decisions"
flow node connect --from design/20260502-001-NOTE-api/api-notes --to design/20260502-001-NOTE-api/decisions --graph design/20260502-001-NOTE-api --relationship related
```

This gives you linked notes that are easy to browse in the GUI or query from the CLI.

## Use Flow In A Git Project

Use Flow inside the same repository as your code.

```bash
cd /path/to/your-repo
flow init
git add .flow/flow.db .flow/.gitignore
git commit -m "Initialize Flow workspace"
```

Commit these:

- `.flow/flow.db` — the canonical workspace
- `.flow/.gitignore` — keeps generated files out of git

Everything in the ignore list above stays untracked. `.flow/data/` is the default `flow import` source and is only filled by `flow export --out .flow/data`; commit it if you want a plain-text mirror alongside the database.

Typical workflow:

1. Create/update notes and tasks for the feature.
2. Implement code and update task status (`Ready` -> `Running` -> `Done`, plus terminal outcomes such as `Success`, `Failed`, or `Interrupted`).
3. Record validation outcomes in notes.
4. Commit code plus `.flow/flow.db` together for traceable history.

## Global vs Local Mode

Flow has two workspace modes: **global** and **local**.

**Global mode** is a single personal workspace you point Flow at once, independent of any project. Use it as a personal knowledge and task base that is always available regardless of which directory you are in.

**Local mode** ties a workspace to a specific project directory. The `.flow/` folder sits inside your repository, so workspace content travels with the code.

### Set Up the Global Workspace (one time)

```bash
# Point Flow at the directory that will hold your global workspace
flow -g configure --workspace ~/flow-workspace

# Initialize it (creates .flow/ files at the configured path)
flow -g init

# Open the global web service
flow -g service
```

### Set Up a Local Workspace in a Project

The global workspace must be configured first (the step above).

```bash
cd /path/to/your-repo

# Initialize a local workspace and register it with the global GUI
flow init

# Optionally give it its own port, then start it
flow configure --gui-port 4318
flow service
```

### Using the Global GUI as a Workspace Hub

When you start the global web service (`flow -g service`), the sidebar shows a workspace selector listing the global workspace and every registered local workspace. Click any entry to switch context, browse its graphs, and edit its documents — all from the same browser tab.

To see which workspaces are registered:

```bash
flow -g workspace list
```

If a local workspace was moved or deleted, deregister it from **Settings → Workspaces** in the GUI, or re-register the new path with `flow init` from that directory.

## Agent Skills

Flow ships a record-keeping and workflow skill for agents in any domain — software development, management, research paper understanding, and general note taking:

```bash
flow skill list                          # embedded skills and workspace modes
flow skill content [--skill <name>]      # print a skill (default: flow)
flow skill init [--mode dev|note|pm] [--local]   # aliases: flow skills ...
```

`flow init` in a terminal asks once whether to install the Flow skill into `.agents/skills/` and add the managed Flow section to `AGENTS.md`. The default answer installs the complete generic skill (all domains: software development, management, research papers, and note taking). Say no to skip; run `flow skill init --local` later if you change your mind.

`flow skill init` (or `flow skills init`) writes to `~/.agents/skills/` by default; `--local` (alias `--project`) writes `.agents/skills/` in the current workspace and maintains the managed Flow section of `AGENTS.md`. `--mode` composes the skill for a workspace style: `dev` (default) for the full stage workflow with domain playbooks and concept graph notes/explanation/learning, `note` for free-form notebooks and concept maps, `pm` for read-only mirrored tracker tickets.

Recommended pattern:

1. Run `flow skill content` when starting new work.
2. Follow the protocol for the design, plan, implementation, test, review, and commit stages — or use the domain playbook for your work.
3. When tasks are completed and finalized, record commit IDs or version identifiers on those task nodes.

## GUI

```bash
flow service            # start the web service and open it in the browser
flow service stop       # stop the running service

flow desktop            # start the desktop app in the background
flow desktop stop       # stop the running desktop app
```

The web service listens on port 4317 by default; change it per workspace with `flow configure --gui-port <port>`. The desktop app is built with the `wails` build tag (release binaries include it — see [docs/build.md](docs/build.md)) and uses the same embedded frontend assets as the web service, so one frontend build serves both modes. On Windows the desktop app requires the WebView2 runtime.

In both interfaces you can:

- browse graph trees,
- open and edit node content,
- inspect links and neighbors,
- arrange graph visuals.

Open **Settings → Help** (or the header `?` button) for a built-in guide to every feature. It has a filterable topic index and Mermaid diagrams for each workflow.

## CLI Reference

```bash
# Workspace
flow version
flow commands --json
flow init
flow configure --gui-port 4318
flow -g workspace list
flow home get --json
flow home set --title "Welcome" --body "Workspace notes"

# Documents
flow create note --file overview --graph design/001 --title "Overview"
flow create task --file implement --graph development/001 --title "Implement" --status Ready
flow create command --file build --graph development/001 --name build --run "go build ./cmd/flow"
flow update --path data/content/development/001/implement.md --status Done --json
flow delete --path data/content/development/001/implement.md --force
flow search 'title:parser AND -label:archive' --type note --compact

# Nodes and graph
flow node create note --file overview --graph design/001 --title "Overview" --json
flow node list --feature development --status Ready --compact
flow node list --graph development --due-before 2026-06-30 --format json
flow node read --id development/20260502-001-FEAT-example/implement
flow node content --id development/20260502-001-FEAT-example/implement --line-start 1 --line-end 40
flow node update --id development/20260502-001-FEAT-example/implement --status Done --json
flow node move --id development/001/implement --to-graph development/002 --json
flow node merge --id development/001/overview --from development/001/notes --json
flow node delete --id development/001/implement --dry-run --json
flow node connect --from <node-id> --to <node-id> --graph development/20260502-001-FEAT-example --relationship depends-on
flow node disconnect --from <node-id> --to <node-id> --graph development/20260502-001-FEAT-example
flow graph create design/001
flow graph rename design/001 design/002
flow graph delete design/002 --dry-run --json
flow graph path --from <node-id> --to <node-id>
flow graph validate

# Pinned blocks
flow pin list --json
flow pin add --document <id> --block <block-id>
flow pin remove --document <id> --block <block-id>

# Execution and roadmaps
flow run build
flow run build test
flow run build --list
flow roadmap --next
flow roadmap --claim --session <token>

# External trackers
flow sync configure --service jira --host https://example.atlassian.net --project PROJ
flow sync --service jira --alias default --project PROJ

# Import and export
flow export --out /tmp/flow-markdown
flow import --dry-run

# Agent skills
flow skill content
```

All commands and subcommands support help:

```bash
flow <command> --help
flow node --help
flow node read --help
```

## Install

### From Release Assets

Flow provides release assets for:

- `linux/amd64`
- `darwin/amd64` (Intel Mac)
- `darwin/arm64` (Apple Silicon)
- `windows/amd64` and `windows/arm64` (desktop + CLI; WebView2 runtime required for `flow desktop`; installer scripts run in Git Bash or WSL)

**One-liner** (downloads and installs the latest release for your detected OS and architecture):

```bash
curl -fsSL https://github.com/lakshgupta/flow/releases/latest/download/flow-install.sh | bash
```

`flow-install.sh` is the only installer release asset, generated from `scripts/install.sh` — the single source of truth for installer logic.

**Install a specific version**:

```bash
curl -fsSL -o flow-install.sh https://github.com/lakshgupta/flow/releases/download/v0.12.3/flow-install.sh
chmod +x flow-install.sh && ./flow-install.sh 0.12.3
```

**Or run an already downloaded installer**, with or without a version:

```bash
bash ./flow-install.sh
bash ./flow-install.sh 0.12.3
bash ./flow-install.sh v0.12.3
```

If installing from a repository checkout:

```bash
bash ./scripts/install-local-release.sh
```

### Build From Source And Packages

For detailed build steps (local app builds, release binaries, Linux `.deb`, and macOS `.dmg` packaging), see [docs/build.md](docs/build.md).

## Learn More

- [docs/architecture.md](docs/architecture.md)
- [docs/reference.md](docs/reference.md)
- [docs/build.md](docs/build.md)
- [docs/release.md](docs/release.md)
