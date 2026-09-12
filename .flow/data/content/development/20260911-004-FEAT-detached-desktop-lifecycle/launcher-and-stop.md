---
id: development/20260911-004-FEAT-detached-desktop-lifecycle/launcher-and-stop
type: task
graph: development/20260911-004-FEAT-detached-desktop-lifecycle
title: Rework flow desktop start/stop around the detached child
description: 'Rework flow desktop start/stop around the detached child (status: Done, commit: 403352e)'
status: Done
links:
    - node: development/20260911-004-FEAT-detached-desktop-lifecycle/desktop-state
      relationships:
        - depends-on
    - node: development/20260911-004-FEAT-detached-desktop-lifecycle/child-process
      relationships:
        - depends-on
---

cmd/flow: flow desktop (no args) resolves root, stops any running desktop app for that workspace (Restarted), spawns the child with --app-internal using per-OS detach attrs, redirects output to .flow/logs/desktop-startup-YYYYMMDD.log, waits for the desktop state file (and fallback HTTP answer on non-Wails builds), prints Started desktop app for <workspace>. runDesktopStop reads DesktopState: dead-PID stale cleanup, SIGTERM, wait for state removal, friendly not-running message. Fix the aspirational comment on runDesktopStop. Update writeDesktopHelp and the main_test.go help snippet. Acceptance: flow desktop returns to the prompt; stop works with no service running; service and desktop do not interfere.