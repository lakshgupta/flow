---
id: development/20260911-004-FEAT-detached-desktop-lifecycle/root
type: note
graph: development/20260911-004-FEAT-detached-desktop-lifecycle
title: Detached desktop app lifecycle — plan and implementation record
description: 'Plan for the approved detached-desktop design: background launch, per-surface state file, reliable stop'
links:
    - node: design/20260911-002-FEAT-detached-desktop-lifecycle/design
      relationships:
        - relates-to
---

Implement the approved design (design/20260911-002-FEAT-detached-desktop-lifecycle/design): flow desktop spawns a detached child that survives terminal closure; state tracked in <workspace>/.flow/config/desktop-app.json separate from the service; flow desktop stop SIGTERMs the recorded PID and waits for cleanup; restart-on-rerun semantics.

Task graph:
- desktop-state: internal/execution DesktopState helpers (layer 0)
- child-process: --app-internal flag + runDesktopServe child (state write/remove, graceful signal handling, logging, fallback port pick) + per-OS detach attrs (layer 0, uses desktop-state)
- launcher-and-stop: launcher waits for state and prints Started/Restarted; runDesktopStop reads the desktop state file; help text (depends on desktop-state and child-process)
- tests-and-docs: stop-path integration test with real child, launcher arg tests, cli-reference and runDesktopStop comment fixes (depends on launcher-and-stop)

Assumptions: resolveGUIRoot matches desktop root resolution for local+global; window close already terminates the process so deferred removal covers the normal path.
Risks: signal handling must be inside runDesktopServe for defers to run on stop; Windows detach flags differ (per-OS files).
Open questions: none — per-surface state file and restart-on-rerun were user decisions.