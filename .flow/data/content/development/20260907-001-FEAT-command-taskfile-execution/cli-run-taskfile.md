---
id: development/20260907-001-FEAT-command-taskfile-execution/cli-run-taskfile
type: task
graph: development/20260907-001-FEAT-command-taskfile-execution
title: Extend flow run for Taskfile nodes
description: '''flow run <node> [task] [--list] routed through the embedded engine. Done: go test ./cmd/flow -run TestFlowRun ok (7 new tests: default task, named task, unknown-task listing, --list output, invalid Taskfile error, legacy unchanged incl. prose body, legacy rejects task name/--list); full go test ./... 13 packages ok; CLI smoke on temp workspace: default+named tasks print captured output, --list prints aligned name+desc, unknown task exits 1 listing available tasks'' (commit: f7d7fca)'
tags:
    - cli
status: Done
links:
    - node: development/20260907-001-FEAT-command-taskfile-execution/taskfile-runtime
      context: CLI delegates to the embedded engine
      relationships:
        - depends-on
---

Extend the flow run CLI to execute Taskfile command nodes.

## Work

- cmd/flow runRun: resolve node; Taskfile body delegates to the embedded engine (default task or named task; --list); legacy single-command path preserved through the same synthesized code path.
- Unknown task: error listing available tasks.

## Acceptance Criteria

- flow run on a temp workspace runs the default task and prints captured output.
- flow run runs the named task; unknown name errors with the task list.
- flow run --list prints task names/descriptions.
- Existing legacy flow run behavior unchanged (existing tests pass).

## Evidence Strategy

Record CLI smoke output on a temp workspace plus go test ./cmd/... or targeted runRun tests; depends on taskfile-runtime.
