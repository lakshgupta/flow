---
id: development/20260907-002-FIX-sidebar-ux-and-taskfile-yaml/taskfile-yaml-thread-panel
type: task
graph: development/20260907-002-FIX-sidebar-ux-and-taskfile-yaml
title: Stop Taskfile YAML corruption in the thread/expanded panel
description: 'Command documents render the YAML textarea instead of the ProseKit rich editor in EditableThreadDocumentPanel (commit: 8c2efcc)'
tags:
    - fix
    - frontend
status: Done
---

## Acceptance Criteria
- Command thread panels render the Taskfile YAML textarea (value excludes the Output section) and never mount the rich editor.
- Editing the textarea preserves the persisted Output section verbatim in the composed body.
- Verified by vitest: ThreadPanels.command.test.tsx (2 tests).

## Evidence Strategy
ThreadPanels.command.test.tsx + full vitest suite + tsc + build.