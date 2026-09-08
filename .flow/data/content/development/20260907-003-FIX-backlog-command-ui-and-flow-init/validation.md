---
id: development/20260907-003-FIX-backlog-command-ui-and-flow-init/validation
type: task
graph: development/20260907-003-FIX-backlog-command-ui-and-flow-init
title: Validate all backlog fixes
description: 'Run go test ./..., vitest, tsc, and flow init/CLI smoke for the fixes in this sub-graph. Done — all suites green. (commit: f7d7fca)'
tags:
    - test
status: Done
---

## Evidence (2026-09-07)

- `go test ./... -count=1` — 13 packages ok (includes `cmd/flow` agents-guide tests after the new cross-workspace bullet).
- `npx vitest run` — 42 files, 347 tests pass, including the updated `define-editor-extension` union test that registers the new tab-key keymap.
- `npx tsc --noEmit` — clean for all source; only the 5 pre-existing `api.test.ts` errors remain (reproduce on the committed tree, untouched files).
- Fix-specific coverage: `docUtils` round-trip tests for the lossless YAML body; editor-extension test asserts the tab keymap is registered before the flat-list keymap; `ThreadPanels.command.test.tsx` unchanged and passing.
