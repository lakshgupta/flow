# Flow

Capture. Connect. Complete.

Flow is a local Markdown-first workspace for notes, tasks, and execution commands.

You can use Flow as:

- a personal or team note-taking application for engineering context,
- a project planning board backed by plain files,
- a command runner linked to your work graph,
- a browser UI over local Markdown documents.

Flow keeps your records in `.flow/data/content` and rebuilds search/graph indexes from disk.

## Why Flow

Most planning tools split your work across docs, issue trackers, and scripts.
Flow keeps these in one local system:

- notes for context and decisions,
- tasks for execution state,
- commands for repeatable operations,
- links between nodes for traceability.

Everything stays in your repository as Markdown.

## 60-Second Start

```bash
# 1) In your project root
flow init

# 2) Add one note and one task
flow create note --file overview --graph design/20260502-001-FEAT-example --title "Feature overview"
flow create task --file implement --graph development/20260502-001-FEAT-example --title "Implement feature" --status Ready

# 3) Open the web service in the browser
flow service
```

## Core Concepts

- Graph: A directory path under `.flow/data/content`.
  Example: `development/20260502-001-FEAT-example`
- Node: A Markdown document (`note`, `task`, or `command`).
- ID: Derived as `<graph>/<file>` (without `.md`).
- Edge: A link between two nodes (`flow node connect ...`).

Recommended convention:

- Keep design notes in `design/YYYYMMDD-NNN-<type>-<title>`.
- Keep plan/implementation tasks in `development/YYYYMMDD-NNN-<type>-<title>`.

## Use Flow As A Notes App

For note-taking only, you can ignore tasks and commands and just capture structured notes.

```bash
flow create note --file api-notes --graph design/20260502-001-NOTE-api --title "API notes"
flow create note --file decisions --graph design/20260502-001-NOTE-api --title "Decisions"
flow node connect --from design/20260502-001-NOTE-api/api-notes --to design/20260502-001-NOTE-api/decisions --graph design/20260502-001-NOTE-api --relationship related
```

This gives you linked notes that are easy to browse in the GUI or query from CLI.

## Use Flow In A Git Project

Use Flow inside the same repository as your code.

```bash
cd /path/to/your-repo
flow init
git add .flow/data/content .flow/data/home.md .flow/.gitignore
git commit -m "Initialize Flow workspace"
```

Commit these:

- `.flow/data/content/**`
- `.flow/data/home.md`
- `.flow/.gitignore`

Do not commit these generated files:

- `.flow/config/flow.index`
- `.flow/config/flow.index.tmp`
- `.flow/config/gui-server.json`
- `.flow/logs/`

Typical workflow:

1. Create/update notes and tasks for the feature.
2. Implement code and update task status (`Ready` -> `Running` -> `Done` and terminal outcomes such as `Success`, `Failed`, or `Interrupted`).
3. Record validation outcomes in notes.
4. Commit code plus Flow updates together for traceable history.

## Global vs Local Mode

Flow has two workspace modes: **global** and **local**.

**Global mode** is a single personal workspace that lives in your user config directory, independent of any project. Use it as a personal knowledge and task base that is always available regardless of which directory you are in.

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

Before using local mode, the global workspace must be configured (the step above).

```bash
cd /path/to/your-repo

# Initialize a local workspace and register it with the global GUI
flow init

# Open the local web service on its own port
flow configure --gui-port 4318
flow service
```

`flow init` in a project directory registers the project automatically with the global workspace, so it shows up in the **global GUI's workspace switcher** without any extra steps.

### Using the Global GUI as a Workspace Hub

When you start the global web service (`flow -g service`), the sidebar shows a workspace selector listing the global workspace and every registered local workspace. Click any entry to switch context, browse its graphs, and edit its documents — all from the same browser tab.

To see which workspaces are registered:

```bash
flow -g workspace list
```

If a local workspace was moved or deleted and should no longer appear, remove it from the list using the sidebar remove button in the global GUI, or re-register a new path with `flow init` from that directory.

## Use flow skill In Project Work

`flow skill content` prints the Flow execution protocol used by agents and maintainers.

```bash
flow skill content
```

Recommended pattern:

1. Run `flow skill content` when starting a new feature branch.
2. Follow the protocol for design/planning/implementation/test/review/commit stages.
3. When tasks are implemented and committed, record commit IDs on those task nodes.

## GUI

Start the web service:

```bash
flow service
```

Stop it:

```bash
flow service stop
```

Open the desktop app:

```bash
flow desktop
```

In both interfaces you can:

- browse graph trees,
- open and edit node content,
- inspect links and neighbors,
- arrange graph visuals.

## CLI Quick Reference

```bash
flow --help
flow version
flow init
flow configure --gui-port 4317
flow search parser
flow node list --feature development --status Ready --compact
flow node read --id development/20260502-001-FEAT-example/implement
flow run build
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
curl -fsSL -o flow-install.sh https://github.com/lakshgupta/flow/releases/download/v0.11.3/flow-install.sh
chmod +x flow-install.sh && ./flow-install.sh 0.11.3
```

**Or run the installer from a downloaded release archive checkout**:

```bash
bash ./flow-install.sh
bash ./flow-install.sh 0.11.3
bash ./flow-install.sh v0.11.3
```

Note: releases published before mid-2026 also shipped an `install.sh` asset; current releases no longer do — use `flow-install.sh`.

If installing from a repository checkout:

```bash
bash ./scripts/install-local-release.sh
```

### Build From Source And Packages

For detailed build steps (local app builds, release binaries, Linux `.deb`, and macOS `.dmg` packaging), see:

- [docs/build.md](docs/build.md)

## Running Flow

### CLI

All Flow commands work without starting any server:

```bash
flow init
flow create note --graph design/001 --file overview --title "Overview"
flow node list
flow search "my query"
```

### Web service

```bash
# Start the service (opens a browser tab)
flow service

# Stop the service
flow service stop
```

By default the server listens on port 4317. Change it with:

```bash
flow configure --gui-port 4318
```

### Desktop app

Build the desktop binary first (see [docs/build.md](docs/build.md)), then launch it from a desktop terminal (not a VS Code snap terminal):

```bash
flow desktop
```

The desktop app uses the same embedded frontend assets as the web server, so only one frontend build is needed regardless of which mode you run.



## Learn More

- [docs/architecture.md](docs/architecture.md)
- [docs/reference.md](docs/reference.md)
- [docs/build.md](docs/build.md)
- [docs/release.md](docs/release.md)
