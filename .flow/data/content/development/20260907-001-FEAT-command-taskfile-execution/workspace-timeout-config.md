---
id: development/20260907-001-FEAT-command-taskfile-execution/workspace-timeout-config
type: task
graph: development/20260907-001-FEAT-command-taskfile-execution
title: Add per-workspace command timeout config
description: '''internal/config Commands{Timeout} + flow configure --command-timeout. Done: go test ./internal/config/... ok (5 new tests: default fallback, 30m parse, invalid duration, non-positive, write/read round-trip); CLI smoke on temp workspace persists commands.timeout: 45m in flow.yaml'' (commit: 8c2efcc)'
tags:
    - config
status: Done
---

Add a per-workspace command timeout setting.

## Work
- internal/config: add Commands{Timeout string} to Workspace (yaml commands.timeout), default 10m constant, parse/validate duration, persist round-trip.
- cmd/flow runConfigure: add --command-timeout flag (duration string) that updates flow.yaml.
- Expose a typed accessor resolving the effective timeout (config value or default).

## Acceptance Criteria
- config.Load on a workspace without the setting yields the 10m default; with commands.timeout: 30m yields 30m; invalid duration yields a clear error.
- flow configure --command-timeout 45m persists commands.timeout: 45m in flow.yaml.
- go test ./internal/config/... passes with new coverage.

## Evidence Strategy
Record go test output for internal/config and the flow configure round-trip in the task body; validation via go test ./internal/config/... and a CLI smoke on a temp workspace.