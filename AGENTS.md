# Project Guidelines

## Default Workflow

- When the user does not explicitly choose a prompt, infer the correct stage of work and follow this project workflow: design, plan, implement or fix or refactor, test, review, then commit.
- Treat the installed flow skill at [.agents/skills/flow/SKILL.md](.agents/skills/flow/SKILL.md) as the source of truth for stage-specific behavior even when the user does not invoke it explicitly.
- Reuse the matching skill section by default rather than reinterpreting the process from scratch.
- For record-keeping behavior, follow Section 1 of the skill file as the authoritative protocol when prompt wording differs.

## Stage Routing

Use the matching section of the installed flow skill at [.agents/skills/flow/SKILL.md](.agents/skills/flow/SKILL.md):

- New feature design or behavior change: follow [Section 2.1 Design](.agents/skills/flow/SKILL.md)
- Feature planning and Flow task-node creation: follow [Section 2.2 Plan](.agents/skills/flow/SKILL.md)
- Feature implementation from Flow task nodes: follow [Section 2.3 Implement](.agents/skills/flow/SKILL.md)
- Issue fixing: follow [Section 2.4 Fix](.agents/skills/flow/SKILL.md)
- Behavior-preserving structural cleanup: follow [Section 2.5 Refactor](.agents/skills/flow/SKILL.md)
- Validation and test execution: follow [Section 2.6 Test](.agents/skills/flow/SKILL.md)
- Code review: follow [Section 2.7 Review](.agents/skills/flow/SKILL.md)
- Commit creation and Flow record sync: follow [Section 2.8 Commit](.agents/skills/flow/SKILL.md)
- Roadmap planning and parallel batch development: follow [Section 2.9 Roadmap](.agents/skills/flow/SKILL.md)
- Graph structure, node/edge engineering, and dependency ordering: follow [Section 3 Graph Engineering](.agents/skills/flow/SKILL.md)

## Roadmap And Batch Development

- Plan several features up front as approved design notes plus full task graphs, linked by a program roadmap note; feature notes stay `Planned` until development starts.
- Develop planned features together with `flow roadmap` (summary + readiness gaps), `flow roadmap --next` (execution packet), and `flow roadmap --claim --session <token>` (one claimed task per session, Running + session stamp).
- Cross-feature ordering is expressed as `depends-on` edges between task nodes in different sub-graphs.
- Batch stop conditions: two consecutive validation failures, an invalidated design assumption, a cross-feature dependency that is not Done, or an empty ready set with open questions.

## Workspace Modes And Skill Distribution

- `flow skill init [--mode dev|note|pm] [--local]` installs the skill; `--local` (alias `--project`) writes `.agents/skills/` in this workspace and updates the managed Flow section at the bottom of this file.
- This repo runs in `dev` mode. `note` mode relaxes sub-graph naming for free-form notebooks; `pm` mode adds read-only discipline for synced external tickets.
- Tickets mirrored under `.flow/data/content/external/jira/<PROJECT>/` are read-only: refresh with `flow sync --service jira`, link them into plans via edges, never edit them by hand.

## Flow Record Keeping

- Follow the [Flow skill](.agents/skills/flow/SKILL.md) for all record keeping: use Flow graph task/note nodes as the system of record for every phase of work.
- Store graph records under `.flow/data/content`.
- Design records must use `design/YYYYMMDD-NNN-<type>-<title>`.
- Planning and implementation records must use `development/YYYYMMDD-NNN-<type>-<title>`.
- Sub-graph naming pattern is mandatory: `YYYYMMDD-NNN-<type>-<title>` (for example `20260501-001-FEAT-parser-retry-budget`).
- `NNN` is the zero-padded incremental count of directories created on that date.
- For design updates, filter candidate nodes by title/description/tags first, then inspect body content.
- Define and maintain task dependencies with explicit `depends-on` links.
- Refer to the installed flow skill at [.agents/skills/flow/SKILL.md](.agents/skills/flow/SKILL.md) for the full CLI workflow and mandatory protocol.

## Persistent Rules

- **NEVER CHANGE THE GLOBAL WORKSPACE PATH.** The global workspace is configured outside the repository (via `~/.config/flow/global-workspace.yaml`) and contains the canonical `.flow/` directory. Do not reconfigure it via `flow -g configure --workspace`, by editing `~/.config/flow/global-workspace.yaml` programmatically, or by overwriting the committed configuration. Each developer's global workspace location is local and must not be committed or overwritten.
- Keep [docs/architecture.md](../docs/architecture.md) as the approved design source for feature work, including the arrangement and structure of UI components.
- For UI look and feel, refer to [docs/DESIGN.md](../docs/DESIGN.md) for visual language, component styling, and design guidelines.
- Keep Flow `design/YYYYMMDD-NNN-<type>-<title>` and `development/YYYYMMDD-NNN-<type>-<title>` sub-graphs and task/note nodes as the execution source of truth for planned feature work.
- Run relevant validation after code changes whenever feasible.
- Keep changes focused and prefer root-cause fixes over superficial patches.

## Stage Selection

- When the correct stage is unclear, ask the minimum question needed to determine whether the task is design, planning, implementation, fix, refactor, review, or commit work.
- If the user skips the stage name but the intent is clear, apply the corresponding skill workflow automatically.

## Build

This is a Go + React monorepo. The Go binary (`cmd/flow`) embeds frontend assets at build time.

### Build order (full build)

```bash
cd frontend && npm ci && npm run build && cd ..
go build ./cmd/flow
```

### Build frontend only

```bash
cd frontend && npm ci && npm run build
```

This writes generated files to `internal/httpapi/static/`. That directory is git-ignored (except `.gitkeep`). The `--serve-internal` flag is used by `flow service` to launch the HTTP server in a background child process; do not expose it to users or document it.

### Build Go binary only (skip frontend)

```bash
go build ./cmd/flow
```

Useful for CLI-only changes. The web UI will be broken until frontend is rebuilt.

### Version

`internal/buildinfo/VERSION` is the single source of truth (currently `0.5.0-dev`). The release CI validates the git tag against this file.

### Desktop build tags

The `internal/desktop` package uses build tags:
- `runner_wails.go` — `//go:build wails` (real Wails runtime)
- `runner_stub.go` — `//go:build !wails` (stub for CLI-only builds)

Desktop builds use Wails v3. Linux builds pass `gtk3` to target GTK3 + webkit2gtk-4.1 (the default is GTK4/WebKitGTK 6.0), and require `libwebkit2gtk-4.1-dev` on Linux. macOS needs no extra deps.

Cross-compiling: `windows` targets build from any host with `CGO_ENABLED=0` (Wails v3 on Windows is pure Go, no `mingw`). `linux` needs cgo + `libwebkit2gtk-4.1-dev`. `darwin` desktop builds need the Apple SDK, so they only build on macOS.

## Test

### Go tests

```bash
go test ./...
```

No special setup required. Tests create temp directories and do not depend on external services. Some desktop tests are Linux-specific (`*_test.go` with build tags).

Run the same suite under the race detector with `make test-race`: race conditions in the task runner and the derived-index sweeps are invisible to a plain run.

### Frontend unit tests (vitest)

```bash
cd frontend && npm test
```

Test setup at `frontend/src/test/setup.ts` stubs `ResizeObserver`, `matchMedia`, and other browser APIs for jsdom.

### Frontend visual regression tests (Playwright)

```bash
cd frontend && npm run test:visual
```

Snapshot baselines live under `frontend/tests/visual-regression.spec.ts-snapshots/`. These require the GUI server running and may be flaky without proper display server setup.

### No CI test step

The CI workflows (release, installer-validation) do not run Go or frontend tests. They only validate the installer script and build release artifacts. Tests must be run locally.

## Architecture Notes

- **The database is the source of truth.** Content lives in `.flow/flow.db` as Editor.js block JSON (`documents.body_json`). The SQLite index at `.flow/config/flow.index` is a derived cache rebuilt from `flow.db`; never treat index state as canonical and never rebuild it from Markdown files.
- **Mutations write the DB first (one transaction, append a revision), then refresh the derived index.** Never reverse this order.
- **Markdown is export-only.** `.flow/data/*.md` is written by `flow export` (and transient pre-upgrade rollback snapshots under `.flow/config/backups/`, removed once the upgrade succeeds) and read only by `flow import`/`flow export`. The normal read/write path must not touch `.flow/data`.
- `internal/core/` is the shared orchestration layer (transport-agnostic). `cmd/flow/`, `internal/httpapi/`, and `internal/desktop/` are transport adapters only. Keep business logic in `internal/core/`.
- The React frontend at `frontend/` uses Vite, React 19, Tailwind CSS 4, and shadcn/ui. Component aliases use `@/` for `frontend/src/`.
- `skillcontent.go` at repo root embeds the whole `packaging/skills/` tree into the binary via `//go:embed`. The `flow skill list`, `flow skill content`, and `flow skill init` commands read from it.
- `internal/httpapi/static/` is git-ignored — it receives frontend build output. The Go binary embeds it with `embed.FS`.
