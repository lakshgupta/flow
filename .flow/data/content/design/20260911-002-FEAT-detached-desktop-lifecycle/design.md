---
id: design/20260911-002-FEAT-detached-desktop-lifecycle/design
type: note
graph: design/20260911-002-FEAT-detached-desktop-lifecycle
title: Detached desktop app lifecycle with reliable stop
description: flow desktop runs detached from the terminal and flow desktop stop reliably stops it via a dedicated state file
---

Make `flow desktop` launch the app as a detached background process that survives terminal closure, and make `flow desktop stop` reliably stop it via a desktop-specific state file, separate from the web service's.

## Problem

`flow desktop` currently runs the Wails window (or the non-Wails HTTP fallback) in the foreground of the calling terminal: the prompt blocks, and closing the terminal takes the app down (SIGHUP). `flow desktop stop` cannot work today: the desktop process never writes the GUI state file `stopRunningGUI` reads (the comment in runDesktopStop claiming it does is aspirational), so stop errors with "gui server not running" unless a `flow service` is running for the same workspace — and then it kills the service instead.

## Goals

- `flow desktop` returns to the prompt immediately; the app keeps running after the terminal closes.
- `flow desktop stop` stops the app deterministically: read state file, PID liveness check, SIGTERM, graceful quit, state removal. Friendly message when nothing is running.
- Desktop and service are tracked independently: both can run for the same workspace; stopping one never touches the other (user decision).
- Closing the app window normally terminates the process and removes the state file.
- Second `flow desktop` while one runs: restart (stop, then launch), matching `flow service start` semantics; prints "Restarted".

## Non-Goals

- Focusing/reusing an existing window instead of restarting.
- Changes to `flow service` behavior or its state file.
- System tray integration or autostart.

## Architecture

1. State tracking (internal/execution): DesktopState{PID, Port, URL} with DesktopStatePath/Read/Write/Remove, persisted at <workspace>/.flow/config/desktop-app.json, mirroring gui-server.json. The service state file is untouched.
2. Launcher (cmd/flow): `flow desktop` resolves the root (resolveGUIRoot semantics, same as desktop's resolveDesktopRoot), spawns the same executable with hidden flag `desktop --app-internal`, then waits for the desktop state file to appear (and the fallback HTTP port to answer on non-Wails builds) before printing "Started desktop app for <workspace>". The child is detached from the terminal's process group so terminal closure does not propagate: Setpgid on Unix; DETACHED_PROCESS|CREATE_NEW_PROCESS_GROUP on Windows (per-OS files, build-tag style like the desktop runner). stdout/stderr go to a daily desktop-startup-YYYYMMDD.log under .flow/logs, like the service launcher.
3. Child process (cmd/flow runDesktopServe): same root resolution, file logging, a SIGTERM/SIGINT handler that triggers graceful quit (defers run: state file removed on stop, not just window close), then desktop.Run() (Wails loop or browser fallback). State file written before the run loop; removed via defer.
4. Port: Wails builds bind no TCP port (state records PID for stop). Non-Wails fallback picks the configured GUI port, or the first free port above it (+1..+9) if busy (e.g. service running), and records the actual port — removing the current silent collision between service and desktop fallback.
5. Stop (runDesktopStop): reads the desktop state file; stale file with dead PID is cleaned up; SIGTERM then wait for state removal; "Desktop app is not running for <workspace>" when absent.

## Edge Cases

- App already running at start: stop first, then relaunch ("Restarted ...").
- Terminal closed: child is in its own process group; unaffected.
- Crash or kill -9: stale state file; next stop cleans it, next start overwrites it.
- `flow -g desktop` vs local: state lives in whichever workspace the root resolves to, matching current scoping.

## Testing

- Unit tests for desktop state helpers (mirror gui_state tests).
- Stop-path test with a real child process: liveness check, SIGTERM, state removal.
- Launcher test: args construction and per-OS detachment flags.
- Help text: writeDesktopHelp documents start/stop; update main_test.go snippet.

## Docs

writeDesktopHelp, manual/cli-reference.md (Service and desktop section), and the misleading runDesktopStop comment.