---
id: development/20260907-001-FEAT-command-taskfile-execution/feature-validation
type: task
graph: development/20260907-001-FEAT-command-taskfile-execution
title: Feature-wide validation and manual smoke
description: '''Full go test + vitest + tsc + deps smoke (design: Testing Strategy)'' (commit: 8c2efcc)'
tags:
    - test
status: Done
links:
    - node: development/20260907-001-FEAT-command-taskfile-execution/cli-run-taskfile
      context: Full sweep includes CLI behavior
      relationships:
        - depends-on
    - node: development/20260907-001-FEAT-command-taskfile-execution/http-api-runs
      context: Full sweep includes endpoints
      relationships:
        - depends-on
    - node: development/20260907-001-FEAT-command-taskfile-execution/frontend-command-execution
      context: Full sweep includes GUI entry points
      relationships:
        - depends-on
---

Validate the complete feature.

## Acceptance Criteria

- All suites pass.
- Manual smoke recorded with observed behavior in the task body.

## Evidence Strategy

Record full-suite outputs and smoke observations; depends on cli-run-taskfile, http-api-runs, frontend-command-execution.

## Evidence (2026-09-08)

### Suites
- `go test ./...`: all 13 packages ok (includes internal/execution, internal/httpapi, internal/config, cmd/flow).
- `cd frontend && npm test`: 42 files / 351 tests passed.
- `cd frontend && npx tsc --noEmit`: clean (also fixed pre-existing type errors in committed src/lib/api.test.ts: `global` → `globalThis`, unsafe `Response` cast).

### Fix found during validation
- CommandTasksPanel had an inverted gating condition: tasks were only parsed from the body when a persisted Output section already existed, so fresh command nodes (no Output yet) rendered an empty task list; the backend task list (`loadCommandTasks`, authoritative desc) was only fetched via the manual refresh button. Fixed in frontend/src/components/CommandTasksPanel.tsx + docUtils.ts: parse via new `commandTaskfileSource` (fenced YAML block or raw YAML, mirroring backend ExtractTaskfileYAML), fetch backend tasks on mount, merge (backend desc wins, local parse shows just-edited tasks immediately). All 6 originally failing tests now pass.

### Manual smoke (throwaway temp workspace, real binary)
- `flow create command` seeds legacy frontmatter; authoring a Taskfile body with `deps: [a, b]` works.
- `flow run build --list`: lists a, b, default with desc.
- Deps run: `task: [b]` / `task: [a]` interleave (parallel); b failing with exit 3 propagates — CLI exits 1 with the go-task failure chain for default→b.
- Successful run (a, b echo): exit 0, correct ordering.
- Legacy frontmatter run: node still executes through the synthesized one-task path.
- Re-run after a failed run is unaffected; Output content never influences execution (SplitOutputSection excludes it).

### GUI entry points (covered by the passing suites)
- Canvas context-menu Run section: GraphCanvasOverlayInteraction tests (renders tasks for command nodes, hidden otherwise).
- Editor/thread-panel play icons, SSE streaming with poll fallback, output-pane replace-on-new-run: DocumentEditorPane.test (12), ThreadPanels.command.test (10).
- Output persistence through the Markdown-first updateDocument path: internal/httpapi TestCommandRunStartsAndPersistsOutput, rerun-replaces-output test.

### Notes
- CLI runs stream synchronously and do not persist the Output section; per the design note (Control Flow step 4), persistence is the backend run path (POST /api/commands/{id}/run → OnComplete hook).
- Untracked `patch.py` at repo root is a leftover one-off snippet script from earlier work, unrelated to this feature; left untouched.