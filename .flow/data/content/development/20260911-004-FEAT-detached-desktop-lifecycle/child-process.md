---
id: development/20260911-004-FEAT-detached-desktop-lifecycle/child-process
type: task
graph: development/20260911-004-FEAT-detached-desktop-lifecycle
title: Add desktop child-process mode with graceful shutdown
description: 'Add desktop child-process mode with graceful shutdown (status: Done, commit: 403352e)'
status: Done
links:
    - node: development/20260911-004-FEAT-detached-desktop-lifecycle/desktop-state
      relationships:
        - depends-on
---

cmd/flow: hidden --app-internal flag on the desktop command dispatching to runDesktopServe: resolve root via resolveGUIRoot (matching desktop resolution), set up file logging, write DesktopState{os.Getpid, port, url}, install SIGTERM/SIGINT handler that closes a stop channel so defers run, then desktop.Run (Wails or browser fallback). Non-Wails fallback picks configured GUI port or first free +1..+9 and records it. Per-OS SysProcAttr detachment helpers (setpgid Unix; DETACHED_PROCESS+CREATE_NEW_PROCESS_GROUP Windows) in build-tagged files for the launcher. Acceptance: state file written before run and removed on graceful signal; port pick avoids collision with a running service.