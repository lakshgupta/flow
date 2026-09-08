---
id: development/20260907-001-FEAT-command-taskfile-execution/plan
type: note
graph: development/20260907-001-FEAT-command-taskfile-execution
title: 'Plan: command nodes as Taskfiles'
description: 'Implementation plan — status: In Progress (workspace-timeout-config, taskfile-runtime, cli-run-taskfile, http-api-runs, frontend-command-execution, sse-run-streaming Done; feature-validation remains). Maps to design/20260907-001-FEAT-command-taskfile-execution (Approved).'
tags:
    - plan
    - command-nodes
links:
    - node: design/20260907-001-FEAT-command-taskfile-execution/design
      context: Plan implements the approved design note
      relationships:
        - relates-to
---

Implements the approved design: command node bodies are Taskfiles executed by embedded go-task. Sequencing: workspace timeout config -> execution runtime core -> CLI and HTTP transports in parallel -> frontend entry points -> feature-wide validation. Backend core keeps business logic in internal/execution and internal/config; transports stay thin adapters. Risks: new go-task dependency (pin minor, wrap Executor API); Output-section delimiter parsing; output persistence must follow Markdown-first + index-refresh ordering. Cross-node depends-on execution is explicitly deferred.