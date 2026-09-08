---
id: development/20260907-001-FEAT-command-taskfile-execution/sse-run-streaming
type: task
graph: development/20260907-001-FEAT-command-taskfile-execution
title: Stream command run output over SSE
description: '''Replace polling with Server-Sent Events for run output (user-directed 2026-09-07). Registry change notifications + GET /api/command-runs/{runId}/stream + EventSource client with polling fallback. Done: 4 new httptest cases (unknown-run 404, terminal snapshot + close, live push while running, payload shape parity with polling); go test ./... 13 packages ok; vitest 42 files / 347 tests ok incl. 2 new SSE tests (fallback to polling on stream error, pushed snapshot renders); tsc clean for source.'' (commit: 8c2efcc)'
tags:
    - backend
    - frontend
status: Done
links:
    - node: development/20260907-001-FEAT-command-taskfile-execution/http-api-runs
      context: Extends the run-status transport the HTTP task added
      relationships:
        - evolves-from
    - node: design/20260907-001-FEAT-command-taskfile-execution/design
      context: Implements the design's deferred SSE follow-up
      relationships:
        - relates-to
---

## Work

- internal/execution: RunRegistry gained Subscribe/Unsubscribe change notifications. Every run mutation notifies subscribers — run start, output chunks (via a notifyingWriter wrapped around the capture buffer), and terminal finish. Signals are best-effort (buffered channel, non-blocking send), so a slow consumer can never slow the executor.
- internal/httpapi: GET /api/command-runs/{runId}/stream serves Server-Sent Events. The first `run` event is sent immediately with the current snapshot; further snapshots are pushed on registry notifications with bursts coalesced into one snapshot per drain; the stream ends after the first terminal snapshot; 15s comment-line keepalives. Unknown run returns 404 before any streaming. The polling endpoint is retained as a fallback.
- frontend/src/lib/api.ts: streamCommandRunStatus(runId, onUpdate, onError) subscribes via EventSource, parses `run` events into the shared CommandRunStatus shape, and reports transport errors to the caller for fallback handling.
- frontend/src/components/CommandTasksPanel.tsx: follows the active run SSE-first (streamMode "sse" | "poll"); a stream error or missing EventSource support flips to the 500ms polling loop for that run. Run adoption (canvas context menu) and started runs both route through the same streaming effect. onRunFinished semantics unchanged.

## Acceptance Criteria

- First SSE event carries the current snapshot even for an already-finished run; stream closes after the terminal event. (Verified: TestCommandRunStreamEmitsTerminalSnapshotAndCloses)
- Live output is pushed while running, not only at completion. (Verified: TestCommandRunStreamPushesLiveOutputWhileRunning asserts a running snapshot followed by a terminal snapshot containing the output)
- SSE payload decodes to the same shape as the polling endpoint. (Verified: TestCommandRunStreamSnapshotsShareStatusShape)
- Unknown run id returns 404 without streaming. (Verified: TestCommandRunStreamUnknownRunReturns404)
- Frontend falls back to polling when the stream errors and renders pushed snapshots. (Verified: vitest ThreadPanels.command.test.tsx)

## Evidence Strategy

Record go test, vitest, and tsc output; extend command_runs_stream_test.go for the endpoint and ThreadPanels.command.test.tsx for the client behavior.
