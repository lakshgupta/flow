---
id: development/20260907-001-FEAT-command-taskfile-execution/taskfile-runtime
type: task
graph: development/20260907-001-FEAT-command-taskfile-execution
title: Implement go-task runtime core in internal/execution
description: '''go-task dep + taskfile.go: build source (Output split, legacy synth), list tasks, run task + registry, output persistence. Done: go test ./internal/execution/... ok (16 tests: legacy synth, raw/fenced YAML, Output-section exclusion incl. run-level, prose rejection, list+internal filter, success/failure exit-3/timeout/default/unknown-task, OnComplete, WriteOutputSection replace/append/64KB cap, registry concurrency); temp-file cleanup asserted empty; markdown validation relaxed (run OR Taskfile body) with legacy run-wins-over-prose preserved; full go test ./... 13 packages ok'' (commit: 8c2efcc)'
tags:
    - implementation
status: Done
links:
    - node: development/20260907-001-FEAT-command-taskfile-execution/workspace-timeout-config
      context: Runtime reads the per-workspace command timeout
      relationships:
        - depends-on
---

Implement the embedded go-task execution runtime.

## Work
- go.mod: add github.com/go-task/task/v3 (pin minor; vendor via go mod tidy).
- internal/execution/taskfile.go: BuildTaskfileSource (reserved '## Output' delimiter split; raw YAML or single fenced yaml block; legacy synth from frontmatter run:/env:), ListTaskfileTasks, RunTaskfileTask (temp file under .flow/tmp/taskfiles/, Executor with workspace dir, captured stdout/stderr, timeout from workspace config, stdin /dev/null), run registry (run id, status, ring-buffer output, exit code, duration, mutex), output persistence appending/replacing '## Output' via Markdown-first write + index refresh, temp-file cleanup.

## Acceptance Criteria
- Bodies with a '## Output' section execute identically to the same body without it.
- Legacy node with run:/env: produces a working default task.
- Running an echo task captures stdout, exit code 0, duration; failing command yields non-zero exit and Failed status; timeout yields Failed (timeout).
- Output persistence writes Markdown first, then refreshes index; capped at 64KB tail.
- go test ./internal/execution/... passes with coverage for all build/list/run/persist/cleanup cases.

## Evidence Strategy
Record go test ./internal/execution/... output in the task body; temp-file cleanup verified by test asserting directory empty after run.