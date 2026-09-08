---
id: design/20260907-001-FEAT-command-taskfile-execution/design
type: note
graph: design/20260907-001-FEAT-command-taskfile-execution
title: Command nodes as Taskfiles (go-task execution)
description: 'Design proposal — status: Approved'
tags:
    - design
    - command-nodes
links:
    - node: design/20260907-001-FEAT-command-taskfile-execution/implement
      context: Design note guides the implementation task
      relationships:
        - relates-to
---

## Status

Approved (2026-09-07).

## Summary

Each command-type Flow node becomes a Taskfile document: its body holds a standard taskfile.dev Taskfile (YAML, version '3') defining one or more named tasks. Execution is powered by github.com/go-task/task/v3 embedded as a Go library — no external task binary required. Users run tasks by pointing at a command node: in the CLI (flow run <node> [task]), via a Run section in the canvas right-click context menu listing every task the node defines, or via play icons next to each task when the node is open in the editor. Run output is persisted into the node body under a reserved '## Output' heading that never affects subsequent execution. The current single-shell-command frontmatter (run: + env:) remains supported as a legacy form that synthesizes a one-task Taskfile.

## Problem

Command nodes exist in the data model (frontmatter parsing, canvas rendering, flow run CLI) but are unusable from the UI: creation is blocked in three places, there is no HTTP endpoint to execute commands, and the CLI can only run a single hardcoded shell string with no dependency semantics, output capture, or multi-command structure. The Taskfile format solves all of these at once with a human-editable YAML standard supporting parallel deps, env, dir, preconditions, and output styles.

## Goals

- A command node's body is a valid Taskfile; users author multiple tasks per node with full go-task syntax (cmds, deps, env, dir, preconditions).
- Embedded go-task engine: flow run <node-id-or-name> [task] and the GUI path both execute through the same internal/execution runtime.
- Canvas right-click on a command node shows a Run section listing all of the node's tasks; selecting one executes it.
- Opening a command node in the editor lists its tasks with a play icon per task; clicking runs that task.
- Run output (stdout/stderr, exit status, duration) persists into the node body under '## Output' and renders at the bottom of the taskfile view in the editor, streaming live while running. Each new run clears and replaces the output pane; only the latest run's output is ever displayed.
- Creation guard removed: all three create entry points seed a starter Taskfile body.
- Legacy nodes with frontmatter run:/env: still run via a synthesized single-task Taskfile.
- Per-workspace command timeout, configurable via flow configure (default 10m).

## Non-Goals

- Cross-node depends-on execution: Flow depends-on edges between different command nodes are not wired into go-task in v1 — deferred to a future release.
- A full terminal emulator (PTY, interactivity, stdin input); tasks run non-interactively with captured output.
- Remote Taskfile includes (HTTP/Git); local includes inside the workspace resolve normally.
- Replacing the name/run frontmatter schema; it stays valid for legacy nodes and as the external selector name.
- Full run-history persistence: only the latest run's output is persisted in v1.

## User Experience

1. Creating a command node seeds a starter body: version '3' with a default task that echoes hello.
2. Opening a command node replaces the rich text editor with a dedicated plain-text textarea that holds only the Taskfile YAML: YAML is written exclusively there and stays exactly as typed (monospace, whitespace preserved). The reserved '## Output' section is app-managed — it is never rendered inside the textarea and is re-attached verbatim whenever the YAML is edited, keeping the persisted body in the canonical shape (YAML, blank line, heading, blank line, output).
3. Right-click a command node on the canvas: the context menu gains a Run section (below the color picker, above Delete) listing each task with its desc; selecting one starts the run.
4. Opening the command node shows a task list; each row shows the task name, description, and a play icon that runs it.
5. While running, the Output section at the bottom of the taskfile view streams live from the run registry; on completion the backend persists the final output into the body under '## Output' and the editor shows the persisted version. Starting a new run clears the output pane immediately and replaces it with the new run's output — past-run output is never accumulated in the pane.
6. CLI: flow run <node> runs the default task if present, otherwise lists tasks with guidance; flow run <node> <task> runs a specific task; flow run --list <node> lists tasks. Legacy nodes behave exactly as today.
7. Save-time validation: creating or updating a command node parses the body as a Taskfile; parse errors surface as normal mutation errors before the Markdown is written.

## Architecture

- internal/execution/taskfile.go (new): BuildTaskfileSource (locate reserved '## Output' delimiter, parse the portion above it as raw YAML or a single fenced YAML block; synthesize a one-task Taskfile from frontmatter run:/env: for legacy nodes), ListTaskfileTasks (go-task AST), RunTaskfileTask (temp Taskfile under .flow/tmp/taskfiles/, task.NewExecutor with WithDir workspace root, captured stdout/stderr buffers, timeout from workspace config; run registry keyed by run id with mutex-guarded status, ring-buffer output, exit code, duration; Markdown-first output persistence + index refresh on completion; temp-file cleanup).
- internal/config: Commands{Timeout} setting in flow.yaml, default 10m; flow configure --command-timeout flag.
- internal/httpapi (transport adapter): GET /api/commands/{id}/tasks; POST /api/commands/{id}/run {task}; GET /api/command-runs/{runId} (polling fallback); GET /api/command-runs/{runId}/stream — SSE: first event is the current snapshot, further events are pushed on output chunks and status transitions (registry Subscribe/Unsubscribe change notifications, bursts coalesced into one snapshot per drain), stream ends after the first terminal snapshot, 15s keepalive comment lines.
- cmd/flow: runRun delegates to the embedded engine for Taskfile bodies; legacy path preserved through the same synthesized-Taskfile code path.
- Frontend: remove the three creation guards in App.tsx; seeded starter body; Run section in GraphCanvasOverlayInteraction; command nodes edit the Taskfile in a dedicated YAML textarea (docUtils commandBodyParts/commandTaskfileSection/commandBodyWithTaskfile split the body at the reserved heading and recompose it losslessly); task list with play icons; output pane that clears on each new run and renders with live polling; flex-aligned task-row and run-status styling.
- go.mod adds github.com/go-task/task/v3 (brings mvdan.cc/sh/v3; no cgo; Go 1.25 compatible). The Executor API is wrapped in one file to contain upstream churn.

## Data And Interfaces

Command node body convention: the Taskfile YAML (raw or single fenced block), followed after any run by a '## Output' heading with the latest run's captured output (tail capped at 64KB; each run replaces the previous section). '## Output' at line start is a reserved delimiter in command-node bodies. Frontmatter env: on a Taskfile-body node is ignored with an editor hint (env belongs in the Taskfile's own env: block). New config: command_timeout per workspace. API contracts: GET /api/commands/{id}/tasks -> [{name, desc}]; POST /api/commands/{id}/run {task} -> {runId}; GET /api/commands/runs/{runId} -> {status, exitCode, durationMs, output}. CLI: flow run <selector> [task], flow run --list <selector>; selector remains node id or short name.

## Control Flow

1. Right-click command node -> GUI fetches task list -> Run section renders.
2. Selecting a task POSTs the run; core validates the task, registers a run, and a goroutine builds the Taskfile source, writes the temp file, runs Executor.Setup + Run(ctx) with output captured; temp file removed after.
3. GUI polls run status until terminal; Output section streams the buffer; on completion the backend appends/replaces the persisted '## Output' section (Markdown-first mutation, then index refresh).
4. CLI path is the same core call, synchronous, output streamed directly.
5. Save-time creation/update runs ListTaskfileTasks as validation before the Markdown write.

## Edge Cases And Failure Modes

- Body not valid Taskfile YAML: save rejected with the parser error; a persisted bad node surfaces the parse error when listed or run, never a silent failure.
- Markdown prose with a single yaml fence: fence stripped, inner YAML used; multiple fences or no YAML is a validation error.
- Unknown task name: clean error listing available tasks (GUI banner; CLI same message).
- Long-running tasks: WithTimeout from workspace config (default 10m) cancels context and kills the process; status Failed (timeout).
- interactive tasks or stdin: stdin is /dev/null; unsupported in v1.
- Task name collisions: impossible across nodes (one Taskfile per node); within a node go-task rejects duplicates at parse time.
- '## Output' collision: a line exactly '## Output' in the YAML region is treated as the delimiter (reserved).
- Output size: persisted output capped at tail 64KB; full buffer available from the run registry until process restart.
- Concurrent runs of the same task: allowed; each streams to its own registry entry; the last to finish rewrites the persisted Output section.
- Output write failure: run still reports success with an 'output not saved' warning; execution unaffected.
- Legacy nodes: zero behavior change via synthesized default task from run:/env:.

## Testing Strategy

- Go unit tests (internal/execution): build-source cases (legacy synthesize, fenced, raw, Output split), task listing, run success/exit-code/timeout capture, temp-file cleanup, registry concurrency, output persistence (Markdown-first, index refresh), config resolution.
- HTTP handler tests (httptest): tasks endpoint, run endpoint, poll reaches terminal state.
- CLI test: flow run end-to-end on a temp workspace (echo task), --list output, legacy regression.
- Frontend tests (vitest): guard removal across all three entry points; context menu Run section dispatches run with task name; editor play icons dispatch per-task run; output pane clears on run start and renders statuses and persisted content; YAML textarea shows only the taskfile part and recomposes the body with the Output section preserved on edit.
- Manual: seed node, define a task with deps, run from canvas and editor; confirm parallel dep output and failure propagation.

## Risks And Tradeoffs

- New dependency weight (go-task + mvdan.cc/sh) enlarges the binary; accepted per engine decision; wrap the Executor API in one file.
- Temp-file execution: go-task library needs an on-disk Taskfile; writes under .flow/tmp/ (gitignored), best-effort cleanup with startup sweep.
- Polling vs SSE: superseded 2026-09-07 — run status now streams over Server-Sent Events (GET /api/command-runs/{runId}/stream), with the polling endpoint retained as a fallback for environments without SSE.
- Arbitrary shell execution from a GUI: unchanged risk profile vs existing flow run CLI; server is loopback-only and every run requires an explicit user gesture; no auto-run on render or selection.
- Remote includes disabled in v1 for security.

## Open Questions

None remaining. Deferred to future releases: cross-node depends-on execution; full run-history persistence; Settings-dialog timeout editing.