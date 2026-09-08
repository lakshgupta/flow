---
id: design/20260907-001-FEAT-command-taskfile-execution/implement
type: task
graph: design/20260907-001-FEAT-command-taskfile-execution
title: Implement command nodes as Taskfiles
description: '''Implement command nodes as Taskfiles — all development tasks Done, feature validated (go/frontend suites + manual smoke). Validation: development/20260907-001-FEAT-command-taskfile-execution/feature-validation'' (commit: f7d7fca)'
tags:
    - feature
status: Done
---

Implement the approved design: command node bodies are Taskfiles executed by embedded go-task, across internal/execution, internal/config, cmd/flow, internal/httpapi, and the frontend entry points.

## Acceptance Criteria
- Command nodes execute Taskfile tasks via the embedded go-task engine (CLI flow run, HTTP run endpoint, GUI entry points).
- Run output persists under the reserved '## Output' heading via the Markdown-first mutation path.
- Legacy frontmatter run:/env: nodes keep working through the synthesized one-task Taskfile.

## Evidence Strategy
Development sub-graph tasks + feature-wide validation recorded in development/20260907-001-FEAT-command-taskfile-execution/feature-validation.