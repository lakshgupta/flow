---
id: development/20260908-004-FIX-command-run-ux/fix-notes
type: note
graph: development/20260908-004-FIX-command-run-ux
title: 'Command run UX fixes: phantom tasks, concurrency, cancel'
description: Root causes and decisions for phantom cmds task entry, single active run per command, and task cancellation
tags:
    - fix
links:
    - node: development/20260908-004-FIX-command-run-ux/fix-1-phantom-tasks
      context: Fix note records root cause for the phantom-task rendering bug
      relationships:
        - relates-to
---

Fix stream for three command-run UX issues reported while using the feature.

## Issue 1 — nested keys render as runnable tasks
Root cause: parseTaskfileYaml matched any `key:` at 2+ spaces of indent after `tasks:` as a task entry, so a task's own body keys (`cmds:`, `deps:`, `env:`) could appear as phantom runnable tasks.
Fix (frontend/src/lib/docUtils.ts): task entries are keys at exactly two-space indent under `tasks:`; deeper keys are task-body content; a shallower key ends the tasks section; blank lines, comments, and non-key lines never start a task.
Tests: docUtils.test.ts x3 (nested keys, shallower key terminator, comments/blank lines).

## Issue 2 — concurrent runs on one command node
Root cause: the registry accepted any number of concurrent runs per command; a second run interleaved output and made the persisted Output section ambiguous.
Fix: internal/execution ActiveRunForCommand exposes the running run of a command; internal/httpapi POST /api/commands/{id}/run returns 409 when one is active. Frontend: CommandTasksPanel disables every run button while starting or a run is streaming (backend guard backs the UI).
Tests: TestActiveRunForCommandTracksRunningTask, TestCommandRunRejectsSecondRunWhileOneIsActive (start → 409 → cancel → 202 again), component test "disables other run buttons while a task is running".

## Issue 3 — no way to cancel a running task
Root cause: the executor context was internal to the run goroutine; no cancel path existed.
Fix: taskRunRecord carries a cancelable context (timeout derived from it); RunRegistry.CancelRun cancels and waits (10s cap) for the terminal snapshot; new TaskRunStatusCancelled; POST /api/command-runs/{runId}/cancel answers 200 with the terminal snapshot or 409 for unknown/terminal runs. Frontend: Cancel button in the run-status row (Square icon), enabled exactly while a backend-identified run is in flight (disabled during the placeholder phase and while a cancel request is pending), hidden on terminal; new `cancelled` badge styling.
Tests: TestCancelRunTerminatesTaskWithCancelledStatus, TestCancelRunUnknownRunIsNoOp, TestCommandRunCancelUnknownRunReturns409, component tests "cancels a running task…" and "hides the cancel button once the run is terminal".

## Also fixed in passing
- internal/httpapi/command_runs_stream_test.go TestCommandRunStreamPushesLiveOutputWhileRunning previously shared one httptest.ResponseRecorder between the handler goroutine and the reader loop — a data race (`go test -race` failed). Rewritten against httptest.NewServer; `go test -race -run TestCommandRun ./internal/httpapi` is now clean.

## Validation
- go test ./...: all packages pass.
- go test -race -run TestCommandRun ./internal/httpapi: clean.
- cd frontend && npm test: 42 files / 357 tests pass (6 new).
- npx tsc --noEmit: clean.