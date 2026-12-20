# Build Guide

This document describes how to build Flow from source and how to produce installable desktop packages.

## Build Targets

Flow supports three target families in this repository:

- CLI + web service binary (`flow`)
- Desktop-capable binary (`flow` with Wails build tags)
- Installable desktop packages:
  - Linux `.deb`
  - macOS `.dmg` (`amd64` and `arm64`)

## Prerequisites

Required for all builds:

- Go (version from `go.mod`)
- Node.js 22+
- npm

Linux desktop/release builds additionally require:

- `libwebkit2gtk-4.1-dev`
- `build-essential`

Install on Ubuntu:

```bash
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev build-essential
```

macOS desktop/release builds:

- no extra WebKit install is required (`WebKit.framework` is part of macOS)

## 1) Build The App From Source

### Build frontend assets

```bash
cd frontend
npm ci
npm run build
cd ..
```

This writes generated files to `internal/httpapi/static/`.

### Build a local CLI + web binary

```bash
go build ./cmd/flow
```

Run it:

```bash
./flow version
./flow service
```

## 2) Test From Source

CI does not run the Go or frontend suites — the release workflows only validate the installer and build artifacts — so run these locally before committing.

| Area | Command | Covers |
| --- | --- | --- |
| Go | `go test ./...` | store, markdown, index, graph, workspace, execution, HTTP API, CLI |
| Go, race detector | `make test-race` | the same suite under `-race` |
| Frontend | `cd frontend && npm test` | Vitest component and unit tests |
| Frontend, visual | `cd frontend && npm run test:visual` | Playwright snapshots of the empty-workspace shell |
| Lint, leaked Taskfiles | `make check-taskfile-temps` | a generated `taskfile-*.yml` older than a day outside `.flow/tmp` |

Go tests need no external services: each test creates its own temp directories and loopback listeners.

### Race expectations

`make test-race` runs `go test -race ./...`, which needs cgo and a C toolchain (`build-essential` on Linux, already required above). Expect roughly 25 seconds, most of it in `cmd/flow` and `internal/httpapi`.

A green plain `go test` is not evidence that the concurrency-sensitive paths are clean — the race detector is the only run that observes them:

- `internal/execution` — a command run hands go-task a generated Taskfile entrypoint, copies a child process's stdout and stderr on separate goroutines into one live-output writer, and shares run state (registry snapshots, cancellation, captured output) across goroutines.
- `internal/index` — each rebuild writes a pid-stamped temporary index database that a later sweep reclaims, so the sweep and the rebuild share liveness and file state.

The scratch files these paths create are swept rather than committed: `taskfile-<pid>-<random>.yml` under `.flow/tmp/taskfiles/` and `flow.index.tmp-<pid>` under `.flow/config/`, both reclaimed once their writer is gone or they pass their stale age.

Platform-specific liveness code (`internal/proc`) compiles only under its build tags, so check it from any host with `GOOS=windows go build ./...`.

The GUI runtime tests bind loopback ports taken from the OS ephemeral range and retry the bind: a port reported free can be claimed by a parallel test before the server uses it.

## 3) Build Release Binaries

The release binary builder compiles a desktop-capable `flow` binary and stages release archives under `dist/`.

Linux amd64:

```bash
bash ./scripts/build-release.sh linux amd64
```

macOS amd64 and arm64 (run on macOS — the desktop build needs the Apple SDK):

```bash
FLOW_SKIP_FRONTEND_BUILD=1 bash ./scripts/build-release.sh darwin amd64
FLOW_SKIP_FRONTEND_BUILD=1 bash ./scripts/build-release.sh darwin arm64
```

Windows amd64 and arm64 (desktop build; cross-compiles from Linux or macOS without `mingw`):

```bash
FLOW_SKIP_FRONTEND_BUILD=1 bash ./scripts/build-release.sh windows amd64
FLOW_SKIP_FRONTEND_BUILD=1 bash ./scripts/build-release.sh windows arm64
```

Notes:

- `FLOW_SKIP_FRONTEND_BUILD=1` skips `npm ci && npm run build` when assets were already built.
- The script uses `internal/buildinfo/VERSION` by default, or `FLOW_VERSION` if set.

## 4) Build Installable Packages

### Linux: build `.deb`

The Linux package script expects the release binary to already exist at `dist/linux-<arch>/flow`.

```bash
# 1) Build release binary
bash ./scripts/build-release.sh linux amd64

# 2) Build .deb package
bash ./scripts/build-package-linux.sh amd64
```

Output:

- `dist/flow_<version>_amd64.deb`

Linux package metadata and launcher:

- manifest: `packaging/linux/nfpm.yaml`
- desktop entry: `packaging/linux/flow.desktop`
- icon source: `frontend/src/assets/flow_logo_linux.png` (1024×1024)
- packaged icons: `packaging/linux/icons/flow-<size>x<size>.png` for the freedesktop hicolor sizes 16, 22, 24, 32, 36, 48, 64, 72, 96, 128, 192, 256, 512 (regenerate with `python3 scripts/generate-icons.py`)

Install/uninstall example on Ubuntu:

```bash
sudo apt install ./dist/flow_<version>_amd64.deb
sudo apt remove flow
```

### macOS: build `.dmg`

The macOS packaging script expects the release binary to already exist at `dist/darwin-<arch>/flow` and must run on macOS.

```bash
# 1) Build release binary
FLOW_SKIP_FRONTEND_BUILD=1 bash ./scripts/build-release.sh darwin amd64
FLOW_SKIP_FRONTEND_BUILD=1 bash ./scripts/build-release.sh darwin arm64

# 2) Build .dmg packages
bash ./scripts/build-package-macos.sh amd64
bash ./scripts/build-package-macos.sh arm64
```

Outputs:

- `dist/flow_<version>_darwin_amd64.dmg`
- `dist/flow_<version>_darwin_arm64.dmg`

macOS package metadata and icon source:

- app bundle template: `packaging/macos/Info.plist`
- icon source: `frontend/src/assets/flow_logo_macos.png` (1024×1024; `.icns` built at 16/32/128/256/512 @1x and @2x with `sips` + `iconutil`)

Windows release icon:

- source: `frontend/src/assets/flow_logo_linux.png` (1024×1024)
- multi-size icon: `packaging/windows/flow.ico` (16, 20, 24, 32, 40, 48, 64, 128, 256)
- embedded resources: `cmd/flow/rsrc_windows_amd64.syso` and `cmd/flow/rsrc_windows_arm64.syso` (group icon id 3; regenerate with `go run ./scripts/winicon`)

Linux desktop runtime icon:

- Wails Linux window icon is embedded from `internal/desktop/assets/flow_logo_linux.png`
- source image tracked in frontend: `frontend/src/assets/flow_logo_linux.png`
- Desktop startup writes user-local launcher metadata at `~/.local/share/applications/flow.desktop` and resizes the embedded icon into every freedesktop hicolor size (16, 22, 24, 32, 36, 48, 64, 72, 96, 128, 192, 256, 512) under `~/.local/share/icons/hicolor/<size>/apps/flow.png` so GNOME/Wayland resolves the taskbar icon via desktop entry matching.

Install/uninstall behavior on macOS:

- Open `.dmg`, drag `Flow.app` to Applications
- Uninstall by moving `Flow.app` to Trash

## 5) Run Desktop Mode

Once the binary is built and installed:

```bash
flow desktop
```

Stop desktop app from CLI:

```bash
flow desktop stop
```

Use the web service mode instead:

```bash
flow service
flow service stop
```

## CI Release Packaging

The release workflow (`.github/workflows/release.yml`) publishes:

- `.tar.gz` + `.sha256` archives for Linux/macOS
- `.zip` + `.sha256` archives for Windows
- generated installer asset `flow-install.sh` (`flow-install.sh` is generated from `scripts/install.sh` by `scripts/gen-flow-install.sh` and is the only installer release asset)

Linux `.deb` and macOS `.dmg` packages are built locally with the packaging scripts above (and their per-version assets are not published by the workflow).
