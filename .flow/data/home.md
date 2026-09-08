---
id: home
type: home
title: Home
---

## Backlog

(empty — all 2026-09-07 backlog items shipped below)

## Shipped

- 2026-09-08 — Command run UX fixes (development/20260908-004-FIX-command-run-ux): nested Taskfile keys (cmds:, deps:) no longer render as phantom runnable tasks; only one task runs per command node at a time (run buttons disable while a run is active, the API answers 409 for a second run); a running task can be cancelled from the tasks panel (Cancel button enabled only while a run is active, backed by POST /api/command-runs/{runId}/cancel and a new cancelled run status); a run now executes exactly the YAML shown in the editor — pending debounced editor saves are flushed to disk before the run starts, and command editors recompose the body from the YAML draft while preserving the persisted Output section.
- 2026-09-08 — Command-Taskfile feature validation completed: go/frontend suites and tsc all pass (one real bug found and fixed — the tasks panel parsed tasks only when an Output section existed, so fresh command nodes showed an empty task list; now parses fenced or raw YAML Taskfiles and merges the backend task list on mount), plus a manual smoke of `flow run` covering parallel deps, failure propagation, and legacy nodes (development/20260907-001-FEAT-command-taskfile-execution/feature-validation).
- 2026-09-07 — Command nodes are fully usable end to end: a command node's body is a Taskfile (go-task engine embedded, no external binary), runnable from the CLI (`flow run <node> [task] [--list]`), the canvas context-menu Run section, the right-rail editor pane, and thread/expanded mode — each with a task list, play-icon execution, and a live Output pane whose final output persists under the reserved `## Output` heading (design/20260907-001-FEAT-command-taskfile-execution).
- 2026-09-07 — Command run output streams over Server-Sent Events (`GET /api/command-runs/{runId}/stream`): snapshots are pushed on every output chunk and status transition instead of the GUI polling, with the polling endpoint kept as an automatic fallback (development/20260907-001-FEAT-command-taskfile-execution/sse-run-streaming).
- 2026-09-07 — Backlog batch fixed (development/20260907-003-FIX-backlog-command-ui-and-flow-init): YAML edits in the command node persist losslessly even after a run wrote an Output section; Tab no longer wraps non-list blocks into lists (literal tab in code blocks, focus movement elsewhere); run output scrolls inside the right pane instead of widening it; the Working with Commands manual page now documents Taskfile bodies, CLI + GUI execution, and the workspace run timeout; the node type badge uses one style across the right pane, thread mode, and expanded mode; the canvas context menu clamps inside the canvas (no more bottom-edge clipping) with icons aligned on the same row as section titles; `flow init` AGENTS.md guides state that agents must never modify any other workspace; clicking a Favorites graph opens the canvas and reveals + focuses that graph in the Content tree.
