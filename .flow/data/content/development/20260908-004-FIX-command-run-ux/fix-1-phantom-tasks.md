---
id: development/20260908-004-FIX-command-run-ux/fix-1-phantom-tasks
type: task
graph: development/20260908-004-FIX-command-run-ux
title: Stop rendering nested Taskfile keys as tasks
description: '''AC: keys nested under a task (cmds:, deps:, env:) never render as runnable tasks; parser tests cover nested/shallow/comment cases'' (commit: 4ec9d3a)'
tags:
    - fix
status: Done
links:
    - node: development/20260908-004-FIX-command-run-ux/fix-2-single-run
      context: UI run-state handling lands before the concurrency guard consumes it
      relationships:
        - depends-on
---

Acceptance criteria: keys nested under a task (cmds:, deps:, env:) never render as runnable tasks; parser tests cover nested, shallow-boundary, and comment cases. Implemented in parseTaskfileYaml (task keys are exactly two-space indent under tasks:).