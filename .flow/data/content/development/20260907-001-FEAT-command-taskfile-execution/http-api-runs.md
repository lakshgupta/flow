---
id: development/20260907-001-FEAT-command-taskfile-execution/http-api-runs
type: task
graph: development/20260907-001-FEAT-command-taskfile-execution
title: Add command run HTTP endpoints
description: '''GET /api/commands/{id}/tasks, POST /api/commands/{id}/run, GET /api/command-runs/{runId} with Output persistence via core.UpdateDocument. Done: 8 httptest cases (task list, 404 unknown, 422 invalid taskfile, run start + poll terminal, async Output persistence polled, named-task rerun replaces output, unknown-task 400 with list, no-default 400, unknown run 404). Race fixed en route: concurrent same-node runs finished in unpredictable order so the first finisher could overwrite the last finisher''''s output — RunRegistry.LatestTerminalRunForCommand + OnComplete guard now ensure only the latest terminal run persists; test flake from parallel echo-subprocess load on a pre-existing index test resolved by serializing the new run tests. go test ./internal/httpapi/ 8x consecutive ok; full go test ./... 13 packages ok'' (commit: 8c2efcc)'
tags:
    - backend
status: Done
links:
    - node: development/20260907-001-FEAT-command-taskfile-execution/taskfile-runtime
      context: Endpoints call the same runtime
      relationships:
        - depends-on
---

Add the command execution transport endpoints in internal/httpapi.

## Work
- GET /api/commands/{id}/tasks -> parsed [{name, desc}].
- POST /api/commands/{id}/run {task} -> {runId}; starts run in background.
- GET /api/commands/runs/{runId} -> {status, exitCode, durationMs, output}.
- Unknown task / unknown node / parse errors map to clean HTTP errors.

## Acceptance Criteria
- httptest coverage: tasks list, run start, poll reaches terminal state, unknown-task 400 with task list in message.
- Endpoints only served on the loopback GUI server (existing server wiring; no new exposure).

## Evidence Strategy
Record go test ./internal/httpapi/... output; depends on taskfile-runtime.